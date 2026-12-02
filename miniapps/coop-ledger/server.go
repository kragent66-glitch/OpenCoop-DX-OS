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
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	appPrefix   = "/apps/coop-ledger" // every link and form goes back through the web proxy and the gateway
	actorClient = "dxos-apps-actor"   // the web's executor of an approved proposal
	agentPrefix = "dxos-agent-"       // the azp of a cooperative's agent token is dxos-agent-<htx>
	maxFormBody = 16 << 10
)

//go:embed templates/*.html
var templateFiles embed.FS

var (
	htxPattern     = regexp.MustCompile(`^[A-Z0-9_-]{1,20}$`) // the core's rule for X-Dxos-Htx
	knownRoles     = []string{"farmer", "officer", "accountant", "manager", "agent", "system"}
	eventIDPattern = regexp.MustCompile(`^[0-9]{1,19}$`)
	pageNames      = []string{"postings", "seasons", "unassigned", "settlements", "supervisors", "distributions", "distribution", "mine"}
)

// Config is what the server needs from the environment.
type Config struct {
	Secret      string           // DXOS_APP_GATEWAY_SECRET
	Now         func() time.Time // replaceable in tests
	PageTimeout time.Duration    // default 8 s
}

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
		cfg.PageTimeout = 8 * time.Second
	}
	pages := make(map[string]*template.Template, len(pageNames))
	for _, name := range pageNames {
		pages[name] = template.Must(template.New("layout.html").Funcs(templateFuncs).ParseFS(templateFiles, "templates/layout.html", "templates/"+name+".html"))
	}
	return &Server{store: store, core: core, cfg: cfg, pages: pages}
}

// Handler is the whole app: the gateway guard around the routes.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	money := []string{"manager", "accountant"}
	everyone := []string{"manager", "accountant", "officer", "farmer"}
	mux.HandleFunc("GET /postings", s.protected(userRoute, money, s.listPostings))
	mux.HandleFunc("POST /postings", s.protected(userRoute, money, s.addPosting))
	mux.HandleFunc("GET /settlements", s.protected(userRoute, money, s.listSettlements))
	mux.HandleFunc("POST /settlements", s.protected(userRoute, money, s.addSettlement))
	mux.HandleFunc("POST /settlements/{id}/{step}", s.protected(userRoute, money, s.stepSettlement))
	mux.HandleFunc("GET /supervisors", s.protected(userRoute, []string{"manager"}, s.listSupervisors))
	mux.HandleFunc("POST /supervisors", s.protected(userRoute, []string{"manager"}, s.addSupervisor))
	mux.HandleFunc("POST /supervisors/remove", s.protected(userRoute, []string{"manager"}, s.removeSupervisor))
	// The supervisory board may be farmers: the gateway lets every role in, the handlers let only the board check.
	mux.HandleFunc("GET /distributions", s.protected(userRoute, everyone, s.listDistributions))
	mux.HandleFunc("POST /distributions", s.protected(userRoute, money, s.addDistribution))
	mux.HandleFunc("GET /distributions/{id}", s.protected(userRoute, everyone, s.showDistribution))
	mux.HandleFunc("POST /distributions/{id}/check", s.protected(userRoute, everyone, s.checkDistribution))
	mux.HandleFunc("POST /distributions/{id}/approve", s.protected(userRoute, []string{"manager"}, s.approveDistribution))
	mux.HandleFunc("POST /distributions/{id}/discard", s.protected(userRoute, money, s.discardDistribution))
	// The AI layer: the agent reads suggestions; the web's executor runs a draft only after an accountant or manager approved it.
	mux.HandleFunc("GET /agent/suggestions", s.protected(agentRoute, []string{"agent"}, s.suggestSettlements))
	mux.HandleFunc("POST /agent/actions/settlement-issue", s.protected(actorRoute, []string{"accountant", "manager"}, s.issueSettlement))
	// Documents of other plugins and the reads others use, relayed by the web (C4, C5, C6): the role is "system", never a person.
	system := []string{"system"}
	mux.HandleFunc("POST /events/{receiver}", s.protected(eventRoute, system, s.receiveEvent))
	mux.HandleFunc("GET /internal/reads/settlement-offset", s.protected(readRoute, system, s.settlementOffset))
	mux.HandleFunc("GET /internal/reads/seasons", s.protected(readRoute, system, s.seasonsRead))
	mux.HandleFunc("GET /internal/reads/quarter-figures", s.protected(readRoute, system, s.readQuarterFigures))
	mux.HandleFunc("GET /seasons", s.protected(userRoute, money, s.listSeasons))
	mux.HandleFunc("POST /seasons", s.protected(userRoute, money, s.addSeason))
	mux.HandleFunc("POST /seasons/{code}/delete", s.protected(userRoute, money, s.deleteSeason))
	mux.HandleFunc("GET /unassigned", s.protected(userRoute, money, s.listUnassigned))
	mux.HandleFunc("POST /unassigned/{id}/assign", s.protected(userRoute, money, s.assignDocument))
	mux.HandleFunc("GET /mine", s.protected(userRoute, []string{"farmer"}, s.mine))

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && r.URL.Path == "/healthz" {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			_, _ = w.Write([]byte("ok"))
			return
		}
		if !s.fromGateway(r) {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), s.cfg.PageTimeout)
		defer cancel()
		r = r.WithContext(ctx)
		r.Body = http.MaxBytesReader(w, r.Body, maxFormBody)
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
	Sub         string
	Name        string
	Htx         string
	Roles       []string
	Actor       bool // the call is the web's executor running an approved proposal
	Agent       bool // the cooperative's agent: realm role "agent" and azp "dxos-agent-<htx>", as the gateway checks
	AgentClient bool // azp is an agent client, whatever the roles say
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

type tokenPayload struct {
	Sub               string `json:"sub"`
	Name              string `json:"name"`
	PreferredUsername string `json:"preferred_username"`
	HtxCode           string `json:"htx_code"`
	Azp               string `json:"azp"`
	RealmAccess       struct {
		Roles []string `json:"roles"`
	} `json:"realm_access"`
}

// decodeToken reads the claims of the bearer token (APISIX already verified it).
func decodeToken(authorization string) (tokenPayload, bool) {
	token, found := strings.CutPrefix(authorization, "Bearer ")
	parts := strings.Split(token, ".")
	if !found || len(parts) < 2 {
		return tokenPayload{}, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(parts[1], "="))
	var payload tokenPayload
	if err != nil || json.Unmarshal(raw, &payload) != nil || payload.Sub == "" {
		return tokenPayload{}, false
	}
	return payload, true
}

// readClaims decodes the bearer token. A token of the actor client carries no person: the approver
// comes from the three X-Dxos-Acting-* headers (role accountant or manager), which are ignored next to every other token.
func readClaims(authorization string, header http.Header) (Claims, bool) {
	payload, ok := decodeToken(authorization)
	if !ok {
		return Claims{}, false
	}
	if payload.Azp == actorClient {
		sub, role, htx := header.Get("X-Dxos-Acting-Sub"), header.Get("X-Dxos-Acting-Role"), header.Get("X-Dxos-Acting-Htx")
		if sub == "" || len(sub) > 128 || !htxPattern.MatchString(htx) || (role != "accountant" && role != "manager") {
			return Claims{}, false
		}
		return Claims{Sub: sub, Htx: htx, Roles: []string{role}, Actor: true}, true
	}
	if !htxPattern.MatchString(payload.HtxCode) {
		return Claims{}, false
	}
	claims := Claims{Sub: payload.Sub, Name: payload.Name, Htx: payload.HtxCode, AgentClient: strings.HasPrefix(payload.Azp, agentPrefix)}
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
	claims.Agent = claims.Has("agent") && claims.AgentClient
	return claims, true
}

// readSystemClaims is the claims of an event or a read the web relays (C6): the actor client's token, the cooperative named in
// X-Dxos-Htx and, for an event, its id in X-Dxos-Event-Id. No person stands behind it: the role is "system".
func readSystemClaims(authorization string, header http.Header, event bool) (Claims, bool) {
	payload, ok := decodeToken(authorization)
	htx := header.Get("X-Dxos-Htx")
	if !ok || payload.Azp != actorClient || !htxPattern.MatchString(htx) || (event && !eventIDPattern.MatchString(header.Get("X-Dxos-Event-Id"))) {
		return Claims{}, false
	}
	return Claims{Sub: "system", Htx: htx, Roles: []string{"system"}, Actor: true}, true
}

// routeKind says whose token a route accepts: a person's, the agent's or the actor's are never interchangeable.
type routeKind int

const (
	userRoute  routeKind = iota // a signed-in person: neither the agent's nor the actor's token
	agentRoute                  // the cooperative's agent (suggestions)
	actorRoute                  // the web's executor of an approved proposal
	eventRoute                  // an event of the outbox, relayed by the web (the actor client, role system)
	readRoute                   // a read of another plugin, relayed by the web (the actor client, role system)
)

// protected checks the token and the role before the handler runs; the gateway checked them too, this is the second lock.
func (s *Server) protected(kind routeKind, roles []string, handler func(http.ResponseWriter, *http.Request, Claims)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var claims Claims
		var ok bool
		if kind == eventRoute || kind == readRoute {
			claims, ok = readSystemClaims(r.Header.Get("Authorization"), r.Header, kind == eventRoute)
		} else {
			claims, ok = readClaims(r.Header.Get("Authorization"), r.Header)
		}
		if !ok {
			http.Error(w, "Cần đăng nhập", http.StatusUnauthorized)
			return
		}
		if (kind == userRoute && (claims.Actor || claims.AgentClient || claims.Has("agent"))) ||
			(kind == agentRoute && (claims.Actor || !claims.Agent)) || (kind == actorRoute && !claims.Actor) {
			if kind == actorRoute {
				messageVI(w, http.StatusForbidden, "Hành động này chỉ chạy sau khi có người duyệt đề xuất.") // the web shows this on the proposal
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

// userCaller calls the core as the signed-in user: the token goes through unchanged and the core takes the cooperative from it.
func userCaller(r *http.Request) Caller {
	return Caller{Authorization: r.Header.Get("Authorization")}
}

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

// templateFuncs are the helpers of the page templates. Dates are calendar dates (midnight UTC); moments are shown in Vietnam time.
var templateFuncs = template.FuncMap{
	"day":   func(t time.Time) string { return t.Format("02/01/2006") },
	"day2":  func(t time.Time) string { return t.Format(dateLayout) }, // the value of a date input
	"money": moneyText,
	"bp":    bpText,
	"num":   func(n int64) string { return grouped(n) },
	"bpnum": func(bp int) string { return strings.TrimSuffix(bpText(bp), " %") }, // the value of a percentage input
	"dayp":  func(t *time.Time) string { return t.Format("02/01/2006") },         // a nullable date; the template checks nil first
	"dec":   func(n int) int { return n - 1 },
	"kind": func(k string) string {
		if l := kindLabels[k]; l != "" {
			return l
		}
		return debtKindLabels[k]
	},
	"deductions": func(st Settlement) int64 { return st.PrincipalVND + st.InterestVND + st.ServiceFeeVND },
}

// grouped writes a whole number with dots between thousands, as Vietnamese text does: 460000 is "460.000".
func grouped(n any) string {
	var v int64
	switch x := n.(type) {
	case int:
		v = int64(x)
	case int64:
		v = x
	default:
		return ""
	}
	sign := ""
	if v < 0 {
		sign, v = "-", -v
	}
	digits := strconv.FormatInt(v, 10)
	for i := len(digits) - 3; i > 0; i -= 3 {
		digits = digits[:i] + "." + digits[i:]
	}
	return sign + digits
}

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

// messageVI answers an action route with the Vietnamese text the web shows on the proposal.
func messageVI(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"message_vi": message})
}
