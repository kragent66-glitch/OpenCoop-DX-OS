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
	agentClientPrefix = "dxos-agent-"        // the azp of a cooperative's agent token is dxos-agent-<htx>
	actorClient       = "dxos-apps-actor"    // the web's executor of an approved proposal
	appPrefix         = "/apps/coop-finance" // every link and form goes back through the web proxy and the gateway
	maxFormBody       = 16 << 10
)

//go:embed templates/*.html
var templateFiles embed.FS

var (
	htxPattern = regexp.MustCompile(`^[A-Z0-9_-]{1,20}$`) // the core's rule for X-Dxos-Htx
	knownRoles = []string{"farmer", "officer", "accountant", "manager", "agent", "system"}
	pageNames  = []string{"pool", "contracts", "purchases", "purchase", "deliveries", "mine", "advances"}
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
	office := []string{"manager", "accountant", "officer"}
	mux.HandleFunc("GET /pool", s.protected(office, s.showPool))
	mux.HandleFunc("POST /pool", s.protected([]string{"manager"}, s.savePool))
	mux.HandleFunc("GET /contracts", s.protected(office, s.listContracts))
	mux.HandleFunc("POST /contracts", s.protected(money, s.addContract))
	mux.HandleFunc("POST /contracts/{id}/release", s.protected(money, s.releaseContract))
	mux.HandleFunc("POST /repayments", s.protected(money, s.addRepayment))
	mux.HandleFunc("POST /shortfalls/{id}/resolve", s.protected(money, s.resolveShortfall))
	mux.HandleFunc("GET /purchases", s.protected(office, s.listPurchases))
	mux.HandleFunc("POST /purchases", s.protected(office, s.addPurchase))
	mux.HandleFunc("GET /purchases/{id}", s.protected(office, s.showPurchase))
	mux.HandleFunc("POST /purchases/{id}/quotes", s.protected(office, s.addQuote))
	mux.HandleFunc("POST /purchases/{id}/award", s.protected([]string{"manager"}, s.awardPurchase))
	mux.HandleFunc("GET /deliveries", s.protected(office, s.listDeliveries))
	mux.HandleFunc("POST /deliveries", s.protected(office, s.addDelivery))
	mux.HandleFunc("POST /deliveries/{id}/void", s.protected(office, s.voidDelivery))
	mux.HandleFunc("GET /mine", s.protected([]string{"farmer"}, s.mine))
	mux.HandleFunc("POST /deliveries/{id}/confirm", s.protected([]string{"farmer"}, s.confirmDelivery))
	mux.HandleFunc("GET /agent/suggestions", s.protectedAs(agentRoute, []string{"agent"}, s.suggestions))
	mux.HandleFunc("POST /agent/actions/loan-hold", s.protectedAs(actorRoute, money, s.holdContract))
	mux.HandleFunc("POST /agent/actions/loan-remind", s.protectedAs(actorRoute, money, s.remindContract))
	mux.HandleFunc("POST /events/dragon-fruit-lighting", s.protectedAs(eventRoute, []string{"system"}, s.receiveLighting))
	mux.HandleFunc("POST /events/ledger-settlement", s.protectedAs(eventRoute, []string{"system"}, s.receiveSettlement))
	mux.HandleFunc("GET /internal/reads/loan-balance", s.protectedAs(readRoute, []string{"system"}, s.readLoanBalance))
	mux.HandleFunc("GET /internal/reads/disbursement", s.protectedAs(readRoute, []string{"system"}, s.readDisbursement))
	mux.HandleFunc("GET /internal/reads/repayment", s.protectedAs(readRoute, []string{"system"}, s.readRepayment))
	mux.HandleFunc("GET /advances", s.protected(office, s.advancesPage))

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
	Sub     string
	Name    string
	Htx     string
	Roles   []string
	Actor   bool   // the call is the web's executor running an approved proposal
	System  bool   // the core's relay of an event or of a read of another app: azp "dxos-apps-actor" and X-Dxos-Htx, no person
	EventID string // X-Dxos-Event-Id of a relayed event
	Agent   bool   // the cooperative's agent: realm role "agent" and azp "dxos-agent-<htx>", as the gateway checks
	// agentClient is true for any token of an agent client, role or not: such a token is never a person's.
	agentClient bool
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

// readClaims decodes the bearer token (APISIX already verified it). A token of the actor client carries no person: the approver
// comes from the three X-Dxos-Acting-* headers (role manager or accountant, the roles that approve money), which are ignored
// next to every other token. A token with odd claims, or a cooperative that is not a cooperative code, gives no claims.
func readClaims(authorization string, header http.Header) (Claims, bool) {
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
	if payload.Azp == actorClient && wantsSystem(header) {
		// The core's relay (events and reads of other apps): no approver, the cooperative is in X-Dxos-Htx.
		htx := header.Get("X-Dxos-Htx")
		if !htxPattern.MatchString(htx) {
			return Claims{}, false
		}
		return Claims{Sub: "system", Htx: htx, Roles: []string{"system"}, System: true, EventID: header.Get("X-Dxos-Event-Id")}, true
	}
	if payload.Azp == actorClient {
		sub, role, htx := header.Get("X-Dxos-Acting-Sub"), header.Get("X-Dxos-Acting-Role"), header.Get("X-Dxos-Acting-Htx")
		if sub == "" || len(sub) > 128 || !htxPattern.MatchString(htx) || !(role == "manager" || role == "accountant") {
			return Claims{}, false
		}
		return Claims{Sub: sub, Htx: htx, Roles: []string{role}, Actor: true}, true
	}
	if !htxPattern.MatchString(payload.HtxCode) {
		return Claims{}, false
	}
	claims := Claims{Sub: payload.Sub, Name: payload.Name, Htx: payload.HtxCode, agentClient: strings.HasPrefix(payload.Azp, agentClientPrefix)}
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
	claims.Agent = claims.Has("agent") && claims.agentClient
	return claims, true
}

// wantsSystem tells the relay of the core from an approver running an action: the approver sends the Acting-Sub header, the relay
// sends X-Dxos-Htx and never an approver.
func wantsSystem(header http.Header) bool {
	return header.Get("X-Dxos-Acting-Sub") == "" && header.Get("X-Dxos-Htx") != ""
}

// routeKind says whose token a route accepts. A user token, the agent's token and the actor's token are never interchangeable.
type routeKind int

const (
	userRoute  routeKind = iota // a signed-in person: neither the agent's nor the actor's token
	agentRoute                  // the cooperative's agent (suggestions)
	actorRoute                  // the web's executor of an approved proposal
	eventRoute                  // the core's relay of an event another app sent: azp dxos-apps-actor, X-Dxos-Htx, X-Dxos-Event-Id
	readRoute                   // the core's relay of a read of another app's amounts: azp dxos-apps-actor, X-Dxos-Htx
)

// protected is protectedAs for a signed-in person.
func (s *Server) protected(roles []string, handler func(http.ResponseWriter, *http.Request, Claims)) http.HandlerFunc {
	return s.protectedAs(userRoute, roles, handler)
}

// protectedAs checks the token and the role before the handler runs; the gateway checked them too, this is the second lock.
func (s *Server) protectedAs(kind routeKind, roles []string, handler func(http.ResponseWriter, *http.Request, Claims)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		claims, ok := readClaims(r.Header.Get("Authorization"), r.Header)
		if !ok || (kind == userRoute && (claims.Actor || claims.System || claims.agentClient || claims.Has("agent"))) {
			http.Error(w, "Cần đăng nhập", http.StatusUnauthorized)
			return
		}
		if (kind == eventRoute || kind == readRoute) && !claims.System || (kind == eventRoute && claims.EventID == "") {
			s.forbidden(w)
			return
		}
		if (kind == agentRoute && (claims.Actor || claims.System || !claims.Agent)) || (kind == actorRoute && !claims.Actor) {
			if kind == actorRoute {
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

// userCaller calls the core as the signed-in user: the token goes through unchanged and the core takes the cooperative from it.
func userCaller(r *http.Request) Caller {
	return Caller{Authorization: r.Header.Get("Authorization")}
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
	"sub":   func(a, b int64) int64 { return a - b },
	"bpnum": func(bp int) string { return strings.TrimSuffix(bpText(bp), " %") }, // the value of a percentage input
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
