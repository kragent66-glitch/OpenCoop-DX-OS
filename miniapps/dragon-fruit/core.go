// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 OpenTea Developers

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// The core client of the plugin (docs/miniapps.md, section 10). Standard library only.

const (
	corePath       = "/api/internal/apps/core"
	graphqlPath    = "/api/data/graphql"
	coreTimeout    = 5 * time.Second
	uploadTimout   = 30 * time.Second
	maxCoreBody    = 1 << 20
	maxFileContent = 10 << 20 // the cap of PUT/GET /files/content in the core
)

// Caller says on whose behalf the core is called: exactly one of the two fields is set.
type Caller struct {
	Authorization string // user mode: the user's "Bearer ..." header, unchanged; the core takes the cooperative from the token
	Htx           string // app mode (background work, the agent): the cooperative named in X-Dxos-Htx
}

// CoreError is a core answer that is not 2xx.
type CoreError struct {
	Status  int
	Code    string
	Message string
}

func (e *CoreError) Error() string {
	return fmt.Sprintf("core answered %d %s", e.Status, e.Code)
}

// Household is one household of the cooperative, as Hasura returns it for the caller's role.
type Household struct {
	ID   string
	Name string
}

// File scan states of the core (docs/api-contract.md, "Tệp").
const (
	FilePending     = "pending"
	FileClean       = "clean"
	FileQuarantined = "quarantined"
)

// Core is what the plugin uses of the core; tests replace it with a fake.
type Core interface {
	Households(ctx context.Context, who Caller, role string) ([]Household, error)
	UploadFile(ctx context.Context, who Caller, filename, contentType string, data []byte) (string, error)
	FileStatus(ctx context.Context, who Caller, key string) (string, error)
	FileContent(ctx context.Context, who Caller, key string) ([]byte, string, error)
	RecordAudit(ctx context.Context, who Caller, op, subject string, details map[string]any) error
	AuditEvents(ctx context.Context, who Caller, subject string) (AuditResult, error)
	Notify(ctx context.Context, who Caller, n Notification) error
	RegisterColdRoom(ctx context.Context, who Caller, code, name string) error
	RetireColdRoom(ctx context.Context, who Caller, code string) error
	LatestColdRooms(ctx context.Context, who Caller) (map[string]ColdLatest, error)
	ColdRoomReadings(ctx context.Context, who Caller, code, sensor string, since time.Time, limit int) ([]Reading, error)
	Emit(ctx context.Context, who Caller, topic, subject string, payload map[string]any) (int64, error)
}

// CoreClient calls the core through the gateway with the app's own key.
type CoreClient struct {
	BaseURL string // default http://apisix:9081
	Secret  string // DXOS_APP_GATEWAY_SECRET: never logged, never put in an error
	HTTP    *http.Client
	Files   *http.Client // PUT/GET /files/content up to 10 MB through the gateway
}

// NewCoreClient builds the client; it does not follow redirects, so the key never goes where a redirect points.
func NewCoreClient(baseURL, secret string) *CoreClient {
	if baseURL == "" {
		baseURL = "http://apisix:9081"
	}
	noRedirect := func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &CoreClient{
		BaseURL: strings.TrimRight(baseURL, "/"),
		Secret:  secret,
		HTTP:    &http.Client{Timeout: coreTimeout, CheckRedirect: noRedirect},
		Files:   &http.Client{Timeout: uploadTimout, CheckRedirect: noRedirect},
	}
}

// do sends one request to the app core API and decodes a 2xx JSON answer into out (nil to ignore it).
func (c *CoreClient) do(ctx context.Context, who Caller, method, path string, body any, out any) error {
	var raw []byte
	contentType := ""
	if body != nil {
		var err error
		raw, err = json.Marshal(body)
		if err != nil {
			return err
		}
		contentType = "application/json"
	}
	data, _, err := c.exchange(ctx, c.HTTP, who, method, path, contentType, raw, maxCoreBody)
	if err != nil {
		return err
	}
	if out == nil || len(data) == 0 {
		return nil
	}
	return json.Unmarshal(data, out)
}

// exchange sends one core API request and returns a 2xx answer's body (at most limit bytes) and headers.
func (c *CoreClient) exchange(ctx context.Context, client *http.Client, who Caller, method, path, contentType string, body []byte, limit int64) ([]byte, http.Header, error) {
	if (who.Authorization == "") == (who.Htx == "") {
		return nil, nil, errors.New("a core call needs exactly one of Authorization (user mode) or Htx (app mode)")
	}
	if c.Secret == "" {
		return nil, nil, errors.New("DXOS_APP_GATEWAY_SECRET is not set")
	}
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.BaseURL+corePath+path, reader)
	if err != nil {
		return nil, nil, errors.New("could not build the core request") // the URL error would repeat the path, which can hold a code
	}
	if body != nil {
		req.ContentLength = int64(len(body))
	}
	req.Header.Set("X-Dxos-App-Gateway", c.Secret) // tells the gateway which app this is
	if who.Authorization != "" {
		req.Header.Set("Authorization", who.Authorization)
	} else {
		req.Header.Set("X-Dxos-Htx", who.Htx)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, nil, errors.New("the core did not answer") // never wrap err: it can carry the request URL
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, limit))
	if err != nil {
		return nil, nil, errors.New("the core answer could not be read")
	}
	if res.StatusCode < 200 || res.StatusCode > 299 {
		var failure struct {
			Error struct{ Code, Message string } `json:"error"`
		}
		_ = json.Unmarshal(data, &failure) // a body that is not the error shape leaves the fields empty
		return nil, nil, &CoreError{Status: res.StatusCode, Code: failure.Error.Code, Message: failure.Error.Message}
	}
	return data, res.Header, nil
}

// send runs the request and decodes a 2xx JSON answer into out.
func (c *CoreClient) send(client *http.Client, req *http.Request, out any) error {
	res, err := client.Do(req)
	if err != nil {
		return errors.New("the core did not answer") // never wrap err: it can carry the request URL
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, maxCoreBody))
	if err != nil {
		return errors.New("the core answer could not be read")
	}
	if res.StatusCode < 200 || res.StatusCode > 299 {
		var failure struct {
			Error struct{ Code, Message string } `json:"error"`
		}
		_ = json.Unmarshal(data, &failure) // a body that is not the error shape leaves the fields empty
		return &CoreError{Status: res.StatusCode, Code: failure.Error.Code, Message: failure.Error.Message}
	}
	if out == nil || len(data) == 0 {
		return nil
	}
	return json.Unmarshal(data, out)
}

// Households reads the households of the caller's cooperative through Hasura, with the user's own token and role:
// Hasura filters the rows by the token's htx_code (a farmer sees only their own household).
func (c *CoreClient) Households(ctx context.Context, who Caller, role string) ([]Household, error) {
	if who.Authorization == "" {
		return nil, errors.New("households are read with a user token only")
	}
	raw, _ := json.Marshal(map[string]string{"query": "query { households(order_by: { name: asc }) { id name } }"})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+graphqlPath, bytes.NewReader(raw))
	if err != nil {
		return nil, errors.New("could not build the households request")
	}
	req.Header.Set("Authorization", who.Authorization)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-hasura-role", role)
	var answer struct {
		Data struct {
			Households []struct {
				ID   any    `json:"id"` // a text id or a number, depending on the core's version
				Name string `json:"name"`
			} `json:"households"`
		} `json:"data"`
		Errors []json.RawMessage `json:"errors"`
	}
	if err := c.send(c.HTTP, req, &answer); err != nil {
		return nil, err
	}
	if len(answer.Errors) > 0 {
		return nil, errors.New("hasura answered with errors")
	}
	out := make([]Household, 0, len(answer.Data.Households))
	for _, h := range answer.Data.Households {
		if h.ID == nil {
			continue
		}
		out = append(out, Household{ID: fmt.Sprint(h.ID), Name: h.Name})
	}
	return out, nil
}

// UploadFile asks the core for a key (POST /files), then sends the bytes under it through the gateway (PUT /files/content).
// The plugin runs on dxos-apps-net and cannot reach the public upload_url. The scanner checks the file afterwards, so a
// new file starts as "pending".
func (c *CoreClient) UploadFile(ctx context.Context, who Caller, filename, contentType string, data []byte) (string, error) {
	var created struct {
		Key string `json:"key"`
	}
	body := map[string]any{"filename": filename, "content_type": contentType, "size_bytes": len(data)}
	if err := c.do(ctx, who, http.MethodPost, "/files", body, &created); err != nil {
		return "", err
	}
	if created.Key == "" {
		return "", errors.New("the core gave no file key")
	}
	if _, _, err := c.exchange(ctx, c.Files, who, http.MethodPut, "/files/content?"+url.Values{"key": {created.Key}}.Encode(), contentType, data, maxCoreBody); err != nil {
		return "", fmt.Errorf("upload: %w", err)
	}
	return created.Key, nil
}

// FileStatus answers pending, clean or quarantined.
func (c *CoreClient) FileStatus(ctx context.Context, who Caller, key string) (string, error) {
	var answer struct {
		Status string `json:"status"`
	}
	err := c.do(ctx, who, http.MethodGet, "/files/status?"+url.Values{"key": {key}}.Encode(), nil, &answer)
	return answer.Status, err
}

// FileContent returns the bytes and content type of a file scanned clean (409 FILE_NOT_CLEAN otherwise). The app streams
// them back itself as an attachment because the web proxy refuses a redirect outside /apps/dragon-fruit/.
func (c *CoreClient) FileContent(ctx context.Context, who Caller, key string) ([]byte, string, error) {
	data, header, err := c.exchange(ctx, c.Files, who, http.MethodGet, "/files/content?"+url.Values{"key": {key}}.Encode(), "", nil, maxFileContent+1)
	if err != nil {
		return nil, "", err
	}
	if len(data) > maxFileContent {
		return nil, "", errors.New("the file is over the size the core serves")
	}
	return data, header.Get("Content-Type"), nil
}

// AuditEvent is one event of the audit chain as the core returns it.
type AuditEvent struct {
	Op         string    `json:"op"`
	Subject    string    `json:"subject"`
	EventHash  string    `json:"event_hash"`
	RecordedAt time.Time `json:"recorded_at"`
}

// AuditResult is the events of one subject, newest first, and the verdict on the chain.
type AuditResult struct {
	Events      []AuditEvent `json:"events"`
	ChainIntact bool         `json:"chain_intact"`
}

// Notification is the body of POST /notifications; the app sets the audience and the channels.
type Notification struct {
	Roles []string
	Title string
	Body  string
}

// RecordAudit writes one event into the audit chain (SHA-256 linked); the core adds the cooperative and the source.
func (c *CoreClient) RecordAudit(ctx context.Context, who Caller, op, subject string, details map[string]any) error {
	body := map[string]any{"op": op, "subject": subject, "details": details}
	return c.do(ctx, who, http.MethodPost, "/audit/events", body, nil)
}

// AuditEvents reads back this app's events of one subject, newest first, with the verdict on the chain.
func (c *CoreClient) AuditEvents(ctx context.Context, who Caller, subject string) (AuditResult, error) {
	var answer struct {
		Data AuditResult `json:"data"`
	}
	err := c.do(ctx, who, http.MethodGet, "/audit/events?"+url.Values{"subject": {subject}, "limit": {"20"}}.Encode(), nil, &answer)
	return answer.Data, err
}

// Notify sends an in-app notification (and Telegram, where the person linked it) to roles of the cooperative.
func (c *CoreClient) Notify(ctx context.Context, who Caller, n Notification) error {
	body := map[string]any{
		"audience": map[string]any{"roles": n.Roles},
		"title_vi": n.Title,
		"body_vi":  n.Body,
		"channels": []string{"in_app", "telegram"},
	}
	return c.do(ctx, who, http.MethodPost, "/notifications", body, nil)
}

// The cold rooms of part 4: each one is an entity of kind cold_room of the core (app.yaml, telemetry.asset_types),
// so its sensors publish htx/<HTX>/cold_room/<code>/<sensor> over MQTT.

const (
	coldRoomKind    = "cold_room"
	coldRoomNGSI    = "AgriWarehouse"
	sensorTemp      = "temperature"
	sensorHumidity  = "humidity"
	maxColdReadings = 1000
)

var errInvalidColdRoomCode = errors.New("invalid cold room code")

// Reading is one sensor value of a cold room.
type Reading struct {
	Sensor string    `json:"sensor"`
	TS     time.Time `json:"ts"`
	Value  float64   `json:"value"`
}

// Sample is one reading and the moment it was taken.
type Sample struct {
	Value float64
	At    time.Time
}

// ColdLatest holds the newest reading of each sensor of a cold room; nil means no reading yet.
type ColdLatest struct {
	Temperature *Sample
	Humidity    *Sample
}

func coldRoomPath(code string) (string, error) {
	if !ValidCode(code) {
		return "", errInvalidColdRoomCode
	}
	return "/assets/" + coldRoomKind + "/" + url.PathEscape(code), nil
}

// RegisterColdRoom makes the cold room an entity of the core, so its sensors can publish over MQTT.
func (c *CoreClient) RegisterColdRoom(ctx context.Context, who Caller, code, name string) error {
	path, err := coldRoomPath(code)
	if err != nil {
		return err
	}
	return c.do(ctx, who, http.MethodPut, path, map[string]any{"name_vi": name, "attributes": map[string]any{}}, nil)
}

// RetireColdRoom stops the entity; the core keeps its readings.
func (c *CoreClient) RetireColdRoom(ctx context.Context, who Caller, code string) error {
	path, err := coldRoomPath(code)
	if err != nil {
		return err
	}
	err = c.do(ctx, who, http.MethodDelete, path, nil, nil)
	var failure *CoreError
	if errors.As(err, &failure) && failure.Status == http.StatusNotFound {
		return nil // it was never registered, nothing to stop
	}
	return err
}

// LatestColdRooms returns the newest temperature and humidity of every active cold room, keyed by code (NGSI-LD, one call).
func (c *CoreClient) LatestColdRooms(ctx context.Context, who Caller) (map[string]ColdLatest, error) {
	type property struct {
		Value      *float64  `json:"value"`
		ObservedAt time.Time `json:"observedAt"`
	}
	var entities []struct {
		ID       string    `json:"id"` // urn:ngsi-ld:<type>:<htx>:<code>
		Temp     *property `json:"temperature"`
		Humidity *property `json:"humidity"`
	}
	if err := c.do(ctx, who, http.MethodGet, "/ngsi-ld/entities?type="+coldRoomNGSI, nil, &entities); err != nil {
		return nil, err
	}
	value := func(p *property) *Sample {
		if p == nil || p.Value == nil {
			return nil
		}
		return &Sample{Value: *p.Value, At: p.ObservedAt}
	}
	latest := make(map[string]ColdLatest, len(entities))
	for _, e := range entities {
		latest[e.ID[strings.LastIndex(e.ID, ":")+1:]] = ColdLatest{Temperature: value(e.Temp), Humidity: value(e.Humidity)}
	}
	return latest, nil
}

// ColdRoomReadings returns the readings of one sensor since the given time, newest first.
func (c *CoreClient) ColdRoomReadings(ctx context.Context, who Caller, code, sensor string, since time.Time, limit int) ([]Reading, error) {
	path, err := coldRoomPath(code)
	if err != nil {
		return nil, err
	}
	query := url.Values{"sensor": {sensor}, "from": {since.UTC().Format(time.RFC3339)}}
	if limit > 0 {
		query.Set("limit", strconv.Itoa(limit))
	}
	var answer struct {
		Readings []Reading `json:"readings"`
	}
	if err := c.do(ctx, who, http.MethodGet, path+"/readings?"+query.Encode(), nil, &answer); err != nil {
		return nil, err
	}
	return answer.Readings, nil
}

// Emit sends one event to the core's event box (POST /events, core >= 1.32.0); the core stores it as
// app.dragon-fruit.<topic> for the cooperative of the call and answers its id.
func (c *CoreClient) Emit(ctx context.Context, who Caller, topic, subject string, payload map[string]any) (int64, error) {
	var answer struct {
		ID int64 `json:"id"`
	}
	err := c.do(ctx, who, http.MethodPost, "/events", map[string]any{"topic": topic, "subject": subject, "payload": payload}, &answer)
	return answer.ID, err
}
