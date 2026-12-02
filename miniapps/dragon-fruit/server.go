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
	"strings"
	"time"
)

const agentClientPrefix = "dxos-agent-" // the azp of a cooperative's agent token is dxos-agent-<htx>

const (
	appPrefix        = "/apps/dragon-fruit" // every link and form goes back through the web proxy and the gateway
	maxFormBody      = 16 << 10
	maxCertFileBytes = 10 << 20 // a certificate scan; the core accepts up to 10 MB through PUT /files/content
	maxUploadBody    = maxCertFileBytes + 64<<10
)

//go:embed templates/*.html
var templateFiles embed.FS

var (
	htxPattern  = regexp.MustCompile(`^[A-Z0-9_-]{1,20}$`) // the core's rule for X-Dxos-Htx
	knownRoles  = []string{"farmer", "officer", "accountant", "manager", "agent", "system"}
	actorClient = "dxos-apps-actor" // the web's executor of an approved proposal
)

// Config is what the server needs from the environment.
type Config struct {
	Secret        string           // DXOS_APP_GATEWAY_SECRET
	PublicBaseURL string           // DXOS_PUBLIC_BASE_URL, for the QR code; empty means no QR code
	Now           func() time.Time // replaceable in tests
	PageTimeout   time.Duration    // the whole of a page request, core calls and queries included; default 8 s
	WorkerTimeout time.Duration    // the whole of a worker run; default 12 s (the agent waits 15 s)
}

const (
	defaultPageTimeout   = 8 * time.Second // the web gives an app 10 s
	defaultWorkerTimeout = 12 * time.Second
	uploadTimeout        = 40 * time.Second // a certificate upload goes to the core and on to the file store
)

// Server holds the plugin's dependencies.
type Server struct {
	store Store
	core  Core
	cfg   Config
	pages map[string]*template.Template
	audit *ttlCache[AuditResult] // the audit verdict of a lot, kept for a minute so anonymous views do not each cost a core call
	temps *ttlCache[TempRange]   // the cold room temperatures of a lot, kept the same way
}

// NewServer parses the page templates and returns the server.
func NewServer(store Store, core Core, cfg Config) *Server {
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	if cfg.PageTimeout == 0 {
		cfg.PageTimeout = defaultPageTimeout
	}
	if cfg.WorkerTimeout == 0 {
		cfg.WorkerTimeout = defaultWorkerTimeout
	}
	pages := make(map[string]*template.Template, len(pageNames))
	for _, name := range pageNames {
		pages[name] = template.Must(template.New("layout.html").Funcs(templateFuncs).ParseFS(templateFiles, "templates/layout.html", "templates/"+name+".html"))
	}
	return &Server{store: store, core: core, cfg: cfg, pages: pages, audit: newTTLCache[AuditResult](cfg.Now, auditCacheTTL, auditCacheMax),
		temps: newTTLCache[TempRange](cfg.Now, auditCacheTTL, auditCacheMax)}
}

// isUpload reports whether the request is one of the certificate uploads, the only multipart bodies of the app.
func isUpload(r *http.Request) bool {
	return r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/manage/") && strings.HasSuffix(r.URL.Path, "/certificate")
}

// Handler is the whole app: the gateway guard around the routes.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	s.routes(mux)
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
		timeout, limit := s.cfg.PageTimeout, int64(maxFormBody)
		switch {
		case strings.HasPrefix(r.URL.Path, "/agent/"):
			timeout = s.cfg.WorkerTimeout
		case isUpload(r):
			timeout, limit = uploadTimeout, maxUploadBody
		}
		ctx, cancel := context.WithTimeout(r.Context(), timeout)
		defer cancel()
		r = r.WithContext(ctx)
		r.Body = http.MaxBytesReader(w, r.Body, limit)
		// ParseForm reads the query, and the body only when it is a urlencoded form: a multipart upload stays unread
		// for its handler, which streams it (the root file system is read-only, so nothing may spill to a temp file).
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

// Office reports whether the caller is a manager or an officer, who keep the catalogues.
func (c Claims) Office() bool { return c.Has("manager") || c.Has("officer") }

// readClaims decodes the bearer token (APISIX already verified it; the signature is not checked here). A token of the
// actor client carries no person: the approver comes from the three X-Dxos-Acting-* headers, which are ignored next to
// every other token. A token with odd claims, or a cooperative that is not a cooperative code, gives no claims.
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
		if sub == "" || len(sub) > 128 || (role != "manager" && role != "officer") || !htxPattern.MatchString(htx) {
			return Claims{}, false
		}
		return Claims{Sub: sub, Htx: htx, Roles: []string{role}, Actor: true}, true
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
			((kind == actorRoute || kind == readRoute) && !claims.Actor) {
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

func (s *Server) logf(format string, args ...any) { log.Printf(format, args...) }

// serverError logs what failed (never a request header) and answers 500.
func (s *Server) serverError(w http.ResponseWriter, what string, err error) {
	s.logf("%s failed: %v", what, err)
	http.Error(w, "Hệ thống chưa xử lý được yêu cầu", http.StatusInternalServerError)
}

// View is what every page template gets.
type View struct {
	Title   string
	Theme   string // "light", "dark" or "" (follow the system)
	Error   string
	Blocked bool   // the error is a gate that refused (spec, section 3): shown with the blocking colour and an icon
	Style   string // the address of the app's stylesheet; renderView fills in the one for signed-in pages
	Notice  string
	Data    any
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

func themeOf(r *http.Request) string {
	if theme := r.Form.Get("theme"); theme == "light" || theme == "dark" {
		return theme
	}
	return ""
}

// render executes the page into a buffer first, so a template error never sends half a page.
func (s *Server) render(w http.ResponseWriter, r *http.Request, status int, page, title, errMsg, notice string, data any) {
	s.renderView(w, r, status, page, View{Title: title, Error: errMsg, Notice: notice, Data: data})
}

// renderView is render with the whole view given, for a page that marks its error as a gate refusal.
func (s *Server) renderView(w http.ResponseWriter, r *http.Request, status int, page string, view View) {
	var out bytes.Buffer
	view.Theme = themeOf(r)
	if view.Style == "" {
		view.Style = appPrefix + fieldStylePath
	}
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
		separator := "?"
		if strings.Contains(path, "?") {
			separator = "&"
		}
		target += separator + "theme=" + theme
	}
	http.Redirect(w, r, target, http.StatusSeeOther)
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func messageVI(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"message_vi": message})
}
