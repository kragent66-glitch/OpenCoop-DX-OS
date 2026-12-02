// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"bytes"
	"context"
	"crypto/subtle"
	"embed"
	"encoding/base64"
	"encoding/json"
	"html/template"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	agentClientPrefix = "dxos-agent-"     // the azp of a cooperative's agent token is dxos-agent-<htx>
	actorClient       = "dxos-apps-actor" // the web's executor of an approved proposal
	appPrefix         = "/apps/rice-coop" // every link and form goes back through the web proxy and the gateway
	maxFormBody       = 16 << 10
)

//go:embed templates/*.html
var templateFiles embed.FS

var (
	htxPattern  = regexp.MustCompile(`^[A-Z0-9_-]{1,20}$`) // the core's rule for X-Dxos-Htx
	knownRoles  = []string{"farmer", "officer", "accountant", "manager", "agent"}
	requestedAt = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?Z$`)
	pageNames   = []string{"plots", "seasons", "season", "inputs", "water", "lots", "message"}
)

// Config is what the server needs from the environment.
type Config struct {
	Secret      string           // DXOS_APP_GATEWAY_SECRET
	Now         func() time.Time // replaceable in tests
	PageTimeout time.Duration    // the whole of a page request, core calls and queries included; default 8 s
}

const defaultPageTimeout = 8 * time.Second // the web gives an app 10 s

// Server holds the plugin's dependencies.
type Server struct {
	store Store
	core  Core
	cfg   Config
	pages map[string]*template.Template
}

// NewServer parses the page templates and returns the server.
func NewServer(store Store, core Core, cfg Config) *Server {
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	if cfg.PageTimeout == 0 {
		cfg.PageTimeout = defaultPageTimeout
	}
	pages := make(map[string]*template.Template, len(pageNames))
	for _, name := range pageNames {
		pages[name] = template.Must(template.New("layout.html").Funcs(templateFuncs).ParseFS(templateFiles, "templates/layout.html", "templates/"+name+".html"))
	}
	return &Server{store: store, core: core, cfg: cfg, pages: pages}
}

// today is the calendar day in Vietnam of the server clock: every window and every gate uses it, never a UTC date.
func (s *Server) today() string { return vnDay(s.cfg.Now()) }

// Handler is the whole app: the gateway guard around the routes.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	farm := []string{"manager", "officer", "farmer"}
	office := []string{"manager", "officer"}
	mux.HandleFunc("GET /plots", s.protected(userRoute, farm, s.listPlots))
	mux.HandleFunc("POST /plots", s.protected(userRoute, office, s.savePlot))
	mux.HandleFunc("POST /plots/{code}/deactivate", s.protected(userRoute, office, s.deactivatePlot))
	mux.HandleFunc("GET /seasons", s.protected(userRoute, farm, s.listSeasons))
	mux.HandleFunc("POST /seasons", s.protected(userRoute, office, s.saveSeason))
	mux.HandleFunc("GET /seasons/{code}", s.protected(userRoute, farm, s.showSeason))
	mux.HandleFunc("POST /seasons/{code}/plantings", s.protected(userRoute, office, s.addPlanting))
	mux.HandleFunc("POST /seasons/{code}/stages", s.protected(userRoute, office, s.saveStage))
	mux.HandleFunc("POST /seasons/{code}/close", s.protected(userRoute, office, s.closeSeason))
	mux.HandleFunc("GET /inputs", s.protected(userRoute, farm, s.listInputs))
	mux.HandleFunc("POST /inputs", s.protected(userRoute, farm, s.addInput))
	mux.HandleFunc("GET /water", s.protected(userRoute, farm, s.listWater))
	mux.HandleFunc("POST /water", s.protected(userRoute, farm, s.addWater))
	mux.HandleFunc("GET /water/{id}/photo", s.protected(userRoute, farm, s.waterPhoto))
	mux.HandleFunc("GET /lots", s.protected(userRoute, office, s.listLots))
	mux.HandleFunc("POST /lots", s.protected(userRoute, office, s.addLot))
	mux.HandleFunc("GET /dashboards/overview", s.protected(userRoute, office, s.dashboard))
	mux.HandleFunc("GET /agent/season-watch", s.protected(agentRoute, []string{"agent"}, s.seasonWatch))
	mux.HandleFunc("POST /agent/actions/record-water-level", s.protected(actorRoute, office, s.recordWaterLevel))
	mux.HandleFunc("POST /agent/actions/notify-stage-due", s.protected(actorRoute, office, s.notifyStageDue))
	mux.HandleFunc("GET /agent/checks/plot_awd", s.protected(checkRoute, append(append([]string{}, farm...), "accountant"), s.checkPlotAWD))
	mux.HandleFunc("GET /internal/reads/quarter-figures", s.protected(readRoute, []string{"system"}, s.readQuarterFigures))

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && r.URL.Path == "/healthz" {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			_, _ = w.Write([]byte("ok")) // the Docker check, the only open path
			return
		}
		if !s.fromGateway(r) {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		// One deadline for the whole request: every core call and query below uses this context.
		timeout := s.cfg.PageTimeout
		if r.Method == http.MethodPost && r.URL.Path == "/water" && timeout < waterRequestTimeout {
			timeout = waterRequestTimeout // a photo upload may take longer than a page; the hooks keep their own 2 s
		}
		ctx, cancel := context.WithTimeout(r.Context(), timeout)
		defer cancel()
		r = r.WithContext(ctx)
		limit := int64(maxFormBody)
		if r.Method == http.MethodPost && r.URL.Path == "/water" {
			limit = maxWaterBody // the one form that carries a file; ParseMultipartForm reads it in its handler
		}
		r.Body = http.MaxBytesReader(w, r.Body, limit)
		if err := r.ParseForm(); err != nil {
			http.Error(w, "Yêu cầu không hợp lệ", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Security-Policy", "script-src 'none'")
		mux.ServeHTTP(w, r)
	})
}

// fromGateway: only APISIX knows the secret and sets it in X-Dxos-App-Gateway. An empty secret refuses everything.
func (s *Server) fromGateway(r *http.Request) bool {
	given := r.Header.Get("X-Dxos-App-Gateway")
	return s.cfg.Secret != "" && subtle.ConstantTimeCompare([]byte(given), []byte(s.cfg.Secret)) == 1
}

// Claims are who is calling: a signed-in user, the agent of a cooperative, or the approver an actor token stands for.
type Claims struct {
	Sub   string
	Name  string
	Htx   string
	Roles []string
	Actor bool // the call is the web's executor running an approved proposal
	Agent bool // the cooperative's agent: realm role "agent" and azp "dxos-agent-<htx>", as the gateway checks
	// RequestedBy is who asked for the draft an actor call carries out; nil unless all four Requested-By headers are valid.
	RequestedBy *RequestedBy
}

// RequestedBy is the sender of a draft (actor v2), not the approver.
type RequestedBy struct {
	Sub  string
	Name string
	Role string
	At   string
}

// requestedBy reads the four X-Dxos-Requested-* headers; the name is percent-encoded (encodeURIComponent). Any bad one gives nil.
func requestedBy(header http.Header) *RequestedBy {
	sub, role, at := header.Get("X-Dxos-Requested-By-Sub"), header.Get("X-Dxos-Requested-By-Role"), header.Get("X-Dxos-Requested-At")
	name, err := url.PathUnescape(header.Get("X-Dxos-Requested-By-Name"))
	if err != nil || !utf8.ValidString(name) || name == "" || utf8.RuneCountInString(name) > 200 || sub == "" || len(sub) > 128 {
		return nil
	}
	if !knownStarter(role) || !requestedAt.MatchString(at) {
		return nil
	}
	if _, err := time.Parse(time.RFC3339Nano, at); err != nil {
		return nil
	}
	return &RequestedBy{Sub: sub, Name: name, Role: role, At: at}
}

func knownStarter(role string) bool {
	return role == "farmer" || role == "officer" || role == "manager" || role == "accountant"
}

// Has reports whether the caller has the role.
func (c Claims) Has(role string) bool {
	for _, r := range c.Roles {
		if r == role {
			return true
		}
	}
	return false
}

// readClaims decodes the bearer token (APISIX already verified it; the signature is not checked here). A token of the
// actor client carries no person: the approver comes from the three X-Dxos-Acting-* headers (role manager or officer;
// any starter role on a check route), which are ignored next to every other token, and the sender of the draft from the
// four X-Dxos-Requested-* headers. A token with odd claims, or a cooperative that is not a cooperative code, gives no claims.
func readClaims(authorization string, header http.Header, kind routeKind) (Claims, bool) {
	token, found := strings.CutPrefix(authorization, "Bearer ")
	parts := strings.Split(token, ".")
	if !found || len(parts) < 2 {
		return Claims{}, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(parts[1], "="))
	if err != nil {
		return Claims{}, false
	}
	var payload struct {
		Sub               string `json:"sub"`
		Name              string `json:"name"`
		PreferredUsername string `json:"preferred_username"`
		HtxCode           string `json:"htx_code"`
		Azp               string `json:"azp"`
		RealmAccess       struct {
			Roles []string `json:"roles"`
		} `json:"realm_access"`
	}
	if json.Unmarshal(raw, &payload) != nil || payload.Sub == "" {
		return Claims{}, false
	}
	if payload.Azp == actorClient {
		if kind == readRoute { // another plugin asking through the core: no person, the HTX is the one the web relays
			htx := header.Get("X-Dxos-Htx")
			if !htxPattern.MatchString(htx) {
				return Claims{}, false
			}
			return Claims{Sub: payload.Sub, Htx: htx, Roles: []string{"system"}, Actor: true}, true
		}
		sub, role, htx := header.Get("X-Dxos-Acting-Sub"), header.Get("X-Dxos-Acting-Role"), header.Get("X-Dxos-Acting-Htx")
		if sub == "" || len(sub) > 128 || !htxPattern.MatchString(htx) || !(role == "manager" || role == "officer" || (kind == checkRoute && knownStarter(role))) {
			return Claims{}, false
		}
		return Claims{Sub: sub, Htx: htx, Roles: []string{role}, Actor: true, RequestedBy: requestedBy(header)}, true
	}
	if !htxPattern.MatchString(payload.HtxCode) {
		return Claims{}, false
	}
	claims := Claims{Sub: payload.Sub, Name: payload.Name, Htx: payload.HtxCode}
	if claims.Name == "" {
		claims.Name = payload.PreferredUsername
	}
	for _, role := range payload.RealmAccess.Roles {
		for _, known := range knownRoles {
			if role == known {
				claims.Roles = append(claims.Roles, role)
			}
		}
	}
	claims.Agent = claims.Has("agent") && strings.HasPrefix(payload.Azp, agentClientPrefix)
	return claims, true
}

// routeKind says whose token a route accepts. A user token, the agent's token and the actor's token are never
// interchangeable: the agent's has the realm role "agent" and an azp starting "dxos-agent-", the actor's is the one whose azp is "dxos-apps-actor".
type routeKind int

const (
	userRoute  routeKind = iota // a signed-in person: neither the agent's nor the actor's token
	agentRoute                  // the cooperative's agent (the worker)
	actorRoute                  // the web's executor of an approved proposal
	checkRoute                  // the web's executor asking a read-only check: the actor's token, any starter role
	readRoute                   // the web relaying another plugin's read: the actor token and X-Dxos-Htx
)

// protected checks the token and the role before the handler runs; the gateway checked them too, this is the second lock.
func (s *Server) protected(kind routeKind, roles []string, handler func(http.ResponseWriter, *http.Request, Claims)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		claims, ok := readClaims(r.Header.Get("Authorization"), r.Header, kind)
		if !ok {
			http.Error(w, "Cần đăng nhập", http.StatusUnauthorized)
			return
		}
		if (kind == userRoute && (claims.Actor || claims.Has("agent"))) ||
			(kind == agentRoute && (claims.Actor || !claims.Agent)) ||
			((kind == actorRoute || kind == checkRoute || kind == readRoute) && !claims.Actor) {
			if kind == actorRoute || kind == checkRoute {
				messageVI(w, http.StatusForbidden, "Hành động này chỉ chạy sau khi có người duyệt đề xuất.") // the web shows this text on the proposal
				return
			}
			s.forbidden(w)
			return
		}
		for _, role := range roles {
			if claims.Has(role) {
				handler(w, r, claims)
				return
			}
		}
		s.forbidden(w)
	}
}

func (s *Server) forbidden(w http.ResponseWriter) {
	http.Error(w, "Vai trò của bạn không dùng được trang này", http.StatusForbidden)
}

// auditCaller is how the plugin writes audit entries and events: in app mode, for the cooperative of the verified claims, with the
// app's own key (as dragon-fruit does). The web accepts a forwarded user token only from its own client (azp nextjs-web) and answers
// 401 to a token of any other client, so the person is named by id in the details of the entry instead of in the actor column.
func auditCaller(c Claims) Caller { return Caller{Htx: c.Htx} }

func (s *Server) logf(format string, args ...any) { log.Printf(format, args...) }

// serverError logs what failed (never a request header) and answers 500.
func (s *Server) serverError(w http.ResponseWriter, what string, err error) {
	s.logf("%s failed: %v", what, err)
	http.Error(w, "Hệ thống chưa xử lý được yêu cầu", http.StatusInternalServerError)
}

// View is what every page template gets.
type View struct {
	Title  string
	Theme  string // "light", "dark" or "" (follow the system)
	Error  string
	Notice string
	Data   any
}

// Href is a link inside the app: the prefix in front, and the theme kept.
func (v View) Href(path string) string {
	if v.Theme != "" {
		separator := "?"
		if strings.Contains(path, "?") {
			separator = "&"
		}
		path += separator + "theme=" + v.Theme
	}
	return appPrefix + path
}

// Action is the form action for a path; it keeps the theme in the query like a link.
func (v View) Action(path string) string { return v.Href(path) }

// templateFuncs are the helpers of the page templates.
var templateFuncs = template.FuncMap{"viday": viDay, "grouped": grouped, "kg": func(n int) string { return grouped(n) + " kg" }}

func themeOf(r *http.Request) string {
	if theme := r.Form.Get("theme"); theme == "light" || theme == "dark" {
		return theme
	}
	return ""
}

// render executes the page into a buffer first, so a template error never sends half a page.
func (s *Server) render(w http.ResponseWriter, r *http.Request, status int, page, title, errMsg, notice string, data any) {
	var out bytes.Buffer
	view := View{Title: title, Theme: themeOf(r), Error: errMsg, Notice: notice, Data: data}
	if err := s.pages[page].ExecuteTemplate(&out, "layout", view); err != nil {
		s.serverError(w, "render "+page, err)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write(out.Bytes())
}

// redirect answers 303 to a page of the app (post, redirect, get), keeping the theme.
func (s *Server) redirect(w http.ResponseWriter, r *http.Request, path string) {
	target := appPrefix + path
	if theme := themeOf(r); theme != "" {
		target += "?theme=" + theme
	}
	http.Redirect(w, r, target, http.StatusSeeOther)
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

// messageVI answers an action or check route with the Vietnamese text the web shows on the proposal.
func messageVI(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"message_vi": message})
}

// coreHookTimeout is the deadline of the core calls made inside a TxHook: the hook runs while the block row is locked, so a
// core that does not answer must not hold the lock for the whole request.
var coreHookTimeout = 2 * time.Second

// hook wraps the body of a TxHook with that deadline.
func hook(body func(ctx context.Context, written TxResult) error) TxHook {
	return func(ctx context.Context, written TxResult) error {
		ctx, cancel := context.WithTimeout(ctx, coreHookTimeout)
		defer cancel()
		return body(ctx, written)
	}
}
