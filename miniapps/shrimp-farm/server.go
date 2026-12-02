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
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const agentClientPrefix = "dxos-agent-" // the azp of a cooperative's agent token is dxos-agent-<htx>

const (
	appPrefix   = "/apps/shrimp-farm" // every link and form goes back through the web proxy and the gateway
	maxFormBody = 16 << 10
)

//go:embed templates/*.html
var templateFiles embed.FS

var (
	htxPattern  = regexp.MustCompile(`^[A-Z0-9_-]{1,20}$`) // the core's rule for X-Dxos-Htx
	knownRoles  = []string{"farmer", "officer", "accountant", "manager", "agent"}
	requestedAt = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?Z$`)
	pageNames   = []string{"ponds", "pond", "feedings", "feeding", "harvests", "trace", "canals", "plans", "hatcheries", "certificates", "batches", "drugs", "pondlog", "incidents", "schedules", "lots", "lot", "buyer_ticket", "ticket_qr"}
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
)

// Server holds the plugin's dependencies.
type Server struct {
	store Store
	core  Core
	cfg   Config
	pages map[string]*template.Template
	audit *auditCache // the audit verdict of a lot, kept for a minute so anonymous views do not each cost a core call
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
	return &Server{store: store, core: core, cfg: cfg, pages: pages, audit: newAuditCache(cfg.Now, auditCacheTTL, auditCacheMax)}
}

// Handler is the whole app: the gateway guard around the routes.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	farm := []string{"manager", "officer", "farmer"}
	office := []string{"manager", "officer"}
	mux.HandleFunc("GET /ponds", s.protected(userRoute, farm, s.listPonds))
	mux.HandleFunc("POST /ponds", s.protected(userRoute, office, s.savePond))
	mux.HandleFunc("GET /ponds/{code}", s.protected(userRoute, farm, s.showPond))
	mux.HandleFunc("POST /ponds/{code}/deactivate", s.protected(userRoute, office, s.deactivatePond))
	mux.HandleFunc("GET /feedings", s.protected(userRoute, farm, s.listFeedings))
	mux.HandleFunc("POST /feedings", s.protected(userRoute, farm, s.addFeeding))
	mux.HandleFunc("GET /feedings/{id}", s.protected(userRoute, farm, s.showFeeding))
	mux.HandleFunc("POST /feedings/{id}", s.protected(userRoute, farm, s.editFeeding))
	mux.HandleFunc("GET /harvests", s.protected(userRoute, office, s.listHarvests))
	mux.HandleFunc("POST /harvests", s.protected(userRoute, office, s.addHarvest))
	mux.HandleFunc("GET /canals", s.protected(userRoute, office, s.listCanals))
	mux.HandleFunc("POST /canals", s.protected(userRoute, office, s.saveCanal))
	mux.HandleFunc("GET /plans", s.protected(userRoute, farm, s.listPlans))
	mux.HandleFunc("POST /plans", s.protected(userRoute, office, s.addPlan))
	mux.HandleFunc("POST /plans/{id}/cancel", s.protected(userRoute, office, s.cancelPlan))
	mux.HandleFunc("GET /hatcheries", s.protected(userRoute, office, s.listHatcheries))
	mux.HandleFunc("POST /hatcheries", s.protected(userRoute, office, s.saveHatchery))
	mux.HandleFunc("GET /certificates", s.protected(userRoute, office, s.listCerts))
	mux.HandleFunc("POST /certificates", s.protected(userRoute, office, s.addCert))
	mux.HandleFunc("GET /certificates/{id}/file", s.protected(userRoute, office, s.certFile))
	mux.HandleFunc("GET /seed-batches", s.protected(userRoute, farm, s.listBatches))
	mux.HandleFunc("POST /seed-batches", s.protected(userRoute, office, s.addBatch))
	mux.HandleFunc("POST /seed-batches/{id}/survival", s.protected(userRoute, office, s.setSurvival))
	mux.HandleFunc("GET /drugs", s.protected(userRoute, office, s.listDrugs))
	mux.HandleFunc("POST /drugs", s.protected(userRoute, office, s.saveDrug))
	mux.HandleFunc("GET /pond-log", s.protected(userRoute, farm, s.listPondLog))
	mux.HandleFunc("POST /pond-log", s.protected(userRoute, farm, s.addPondEvent))
	mux.HandleFunc("GET /incidents", s.protected(userRoute, farm, s.listIncidents))
	mux.HandleFunc("POST /incidents", s.protected(userRoute, farm, s.addIncident))
	mux.HandleFunc("POST /incidents/{id}/close", s.protected(userRoute, office, s.closeIncident))
	mux.HandleFunc("GET /incidents/{id}/photos/{n}", s.protected(userRoute, farm, s.incidentPhoto))
	mux.HandleFunc("POST /advisories", s.protected(userRoute, office, s.addAdvisory))
	mux.HandleFunc("GET /harvest-schedules", s.protected(userRoute, farm, s.listSchedules))
	mux.HandleFunc("POST /harvest-schedules", s.protected(userRoute, office, s.addSchedule))
	mux.HandleFunc("POST /harvest-schedules/{id}/cancel", s.protected(userRoute, office, s.cancelSchedule))
	mux.HandleFunc("GET /lots", s.protected(userRoute, farm, s.listLots))
	mux.HandleFunc("POST /lots", s.protected(userRoute, office, s.addLot))
	mux.HandleFunc("GET /lots/{id}", s.protected(userRoute, farm, s.showLot))
	mux.HandleFunc("POST /lots/{id}/quotes", s.protected(userRoute, office, s.addQuote))
	mux.HandleFunc("POST /lots/{id}/award", s.protected(userRoute, []string{"manager"}, s.awardLot))
	mux.HandleFunc("POST /lots/{id}/tickets", s.protected(userRoute, office, s.addTicket))
	mux.HandleFunc("POST /lots/{id}/tickets/{tid}/confirm", s.protected(userRoute, farm, s.confirmTicket))
	mux.HandleFunc("GET /lots/{id}/tickets/{tid}/qr", s.protected(userRoute, office, s.ticketQR))
	mux.HandleFunc("POST /lots/{id}/tickets/{tid}/void", s.protected(userRoute, office, s.voidTicket))
	mux.HandleFunc("POST /lots/{id}/close", s.protected(userRoute, office, s.closeLot))
	mux.HandleFunc("GET /public/{htx}/ticket/{token}", s.buyerTicket) // the buyer: no account, the address is the key
	mux.HandleFunc("POST /public/{htx}/ticket/{token}", s.buyerTicket)
	mux.HandleFunc("GET /dashboards/overview", s.protected(userRoute, office, s.dashboard))
	mux.HandleFunc("GET /agent/pond-watch", s.protected(agentRoute, []string{"agent"}, s.pondWatch))
	mux.HandleFunc("POST /agent/actions/notify-low-oxygen", s.protected(actorRoute, office, s.notifyLowOxygen))
	mux.HandleFunc("POST /agent/actions/notify-pond-reminder", s.protected(actorRoute, office, s.notifyPondReminder))
	mux.HandleFunc("POST /agent/actions/record-feeding", s.protected(actorRoute, office, s.recordFeeding))
	mux.HandleFunc("GET /agent/checks/pond_active", s.protected(checkRoute, append(farm, "accountant"), s.checkPondActive))
	mux.HandleFunc("GET /internal/reads/quarter-figures", s.protected(readRoute, []string{"system"}, s.readQuarterFigures))
	mux.HandleFunc("GET /public/{htx}/lot/{code}", s.traceLot) // a visitor: no token, no cooperative but the path's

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
		if r.URL.Path == "/agent/pond-watch" {
			timeout = s.cfg.WorkerTimeout
		}
		ctx, cancel := context.WithTimeout(r.Context(), timeout)
		defer cancel()
		r = r.WithContext(ctx)
		limit := int64(maxFormBody)
		if r.Method == http.MethodPost && r.URL.Path == "/certificates" {
			limit = maxUploadBody // the forms that carry files; each is read by ParseMultipartForm in its handler
		} else if r.Method == http.MethodPost && r.URL.Path == "/incidents" {
			limit = maxIncidentBody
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

// PublicHref is the public trace page of a lot, for a link that leaves the app frame.
func (v View) PublicHref(htx, lotCode string) string {
	return v.Href("/public/" + htx + "/lot/" + lotCode)
}

// templateFuncs are the helpers of the page templates. Dates are calendar dates (midnight UTC); moments are shown in Vietnam time.
var templateFuncs = template.FuncMap{
	"number":  number,
	"day":     func(t time.Time) string { return t.Format("02/01/2006") },
	"grouped": grouped,
	"kg":      kgText,
	"money":   moneyText,
	"pct":     pctText,
	"dayp":    func(t *time.Time) string { return t.Format("02/01/2006") }, // a nullable date; the template checks nil first
	"day2":    func(t time.Time) string { return t.Format(dateLayout) },    // the value of a date input
	// groups splits a long hash into words of 8, so it wraps on a phone instead of widening the page.
	"groups": func(hash string) string {
		var words []string
		for len(hash) > 8 {
			words, hash = append(words, hash[:8]), hash[8:]
		}
		return strings.Join(append(words, hash), " ")
	},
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

// serveAttachment hands a stored file to the browser as a download. The web keeps Content-Disposition only for an
// attachment, and adds its own CSP; the name is the last segment of the key, which the core already made safe, cut
// down to plain characters again here so the header can never carry a quote or a line break.
func serveAttachment(w http.ResponseWriter, key, contentType string, content []byte) {
	name := attachmentName(path.Base(key))
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Content-Length", strconv.Itoa(len(content)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(content)
}

func attachmentName(base string) string {
	var b strings.Builder
	for _, r := range base {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '.', r == '-', r == '_':
			b.WriteRune(r)
		default:
			b.WriteByte('_')
		}
	}
	if name := strings.Trim(b.String(), "."); name != "" && len(name) <= 120 {
		return name
	}
	return "tep"
}
