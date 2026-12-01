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
	"strings"
	"time"
)

// The core client of the plugin (docs/miniapps.md, section 10). Standard library only.

const (
	corePath    = "/api/internal/apps/core"
	coreTimeout = 5 * time.Second
	// uploadTimeout is the client timeout of the two calls of a photo upload (up to 10 MB), longer than a call with a small body.
	uploadTimeout = 30 * time.Second
	maxCoreBody   = 1 << 20
	// maxFileContent is the cap of GET /files/content in the core (the 10 MB of PUT /files/content).
	maxFileContent = 10 << 20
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

// Notification is the body of POST /notifications; the app sets the audience, the link and the channels. Exactly one of
// Roles and Users is set; Users holds at most maxNotifyUsers account ids.
type Notification struct {
	Users []string
	Roles []string
	Title string
	Body  string
	Link  string
}

// Core is what the plugin uses of the core; tests replace it with a fake.
type Core interface {
	RecordAudit(ctx context.Context, who Caller, op, subject string, details map[string]any) error
	// EmitEvent puts an event in the cooperative's outbox (service events): topic of at most two segments, payload under 4096 bytes.
	EmitEvent(ctx context.Context, who Caller, topic, subject string, payload map[string]any) error
	Notify(ctx context.Context, who Caller, n Notification) error
	// Households reads the households the signed-in user may see, through Hasura with the user's own token and role:
	// Hasura keeps the cooperative of the token, and a farmer sees only their own household.
	Households(ctx context.Context, authorization, role string) ([]Household, error)
	// UploadFile asks the core for a key (POST /files), then sends the bytes under it (PUT /files/content). The file then waits
	// for the scanner: FileStatus says "pending", "clean" or "quarantined".
	UploadFile(ctx context.Context, who Caller, filename, contentType string, content []byte) (key string, err error)
	FileStatus(ctx context.Context, who Caller, key string) (string, error)
	// FileContent is the bytes and type of a clean file (409 FILE_NOT_CLEAN otherwise); the app streams them back itself.
	FileContent(ctx context.Context, who Caller, key string) ([]byte, string, error)
}

// Household is one household of the cooperative, as the core keeps it (core.households).
type Household struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	KeycloakUserID string `json:"keycloak_user_id"` // "" when the household has no account; the notification audience
}

// maxNotifyUsers is the most people one POST /notifications may name.
const maxNotifyUsers = 20

const (
	graphqlPath     = "/api/data/graphql"
	householdsQuery = `query { households(order_by: { name: asc }) { id name keycloak_user_id } }`
)

// CoreClient calls the core through the gateway with the app's own key.
type CoreClient struct {
	BaseURL string // default http://apisix:9081
	Secret  string // DXOS_APP_GATEWAY_SECRET: never logged, never put in an error
	HTTP    *http.Client
	// UploadHTTP carries UploadFile; same rules as HTTP (no redirect), longer timeout.
	UploadHTTP *http.Client
}

// NewCoreClient builds the client; it does not follow redirects, so the key never goes where a redirect points.
func NewCoreClient(baseURL, secret string) *CoreClient {
	if baseURL == "" {
		baseURL = "http://apisix:9081"
	}
	return &CoreClient{
		BaseURL: strings.TrimRight(baseURL, "/"),
		Secret:  secret,
		HTTP: &http.Client{
			Timeout:       coreTimeout,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		UploadHTTP: &http.Client{
			Timeout:       uploadTimeout,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
}

// do sends one request with a JSON body (nil for none) and decodes a 2xx JSON answer into out (nil to ignore it).
func (c *CoreClient) do(ctx context.Context, who Caller, method, path string, body any, out any) error {
	if body == nil {
		return c.send(ctx, who, method, path, "", nil, out)
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return err
	}
	return c.send(ctx, who, method, path, "application/json", raw, out)
}

// send sends one request with the given body and content type ("" with a nil body for none).
func (c *CoreClient) send(ctx context.Context, who Caller, method, path, contentType string, body []byte, out any) error {
	data, _, err := c.exchange(ctx, who, method, path, contentType, body, maxCoreBody)
	if err != nil {
		return err
	}
	if out == nil || len(data) == 0 {
		return nil
	}
	return json.Unmarshal(data, out)
}

// exchange sends one request and returns a 2xx answer's body (at most limit bytes) and headers; any other status is a
// *CoreError.
func (c *CoreClient) exchange(ctx context.Context, who Caller, method, path, contentType string, body []byte, limit int64) ([]byte, http.Header, error) {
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
	req.Header.Set("X-Dxos-App-Gateway", c.Secret) // tells the gateway which app this is
	if who.Authorization != "" {
		req.Header.Set("Authorization", who.Authorization)
	} else {
		req.Header.Set("X-Dxos-Htx", who.Htx)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	res, err := c.HTTP.Do(req)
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

// RecordAudit writes one event into the audit chain; the core adds the cooperative and the source.
func (c *CoreClient) RecordAudit(ctx context.Context, who Caller, op, subject string, details map[string]any) error {
	body := map[string]any{"op": op, "subject": subject, "details": details}
	return c.do(ctx, who, http.MethodPost, "/audit/events", body, nil)
}

// EmitEvent writes one event into the cooperative's outbox; the core stores the topic as app.rice-coop.<topic>.
func (c *CoreClient) EmitEvent(ctx context.Context, who Caller, topic, subject string, payload map[string]any) error {
	return c.do(ctx, who, http.MethodPost, "/events", map[string]any{"topic": topic, "subject": subject, "payload": payload}, nil)
}

// Households posts one GraphQL query to the data route of the gateway. It does not send the app's key: the data
// route checks the user's token and nothing else, as for the Python apps (docs/miniapps.md, "Đọc dữ liệu lõi").
func (c *CoreClient) Households(ctx context.Context, authorization, role string) ([]Household, error) {
	if authorization == "" {
		return nil, errors.New("reading households needs the user's token")
	}
	raw, err := json.Marshal(map[string]string{"query": householdsQuery})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+graphqlPath, bytes.NewReader(raw))
	if err != nil {
		return nil, errors.New("could not build the data request")
	}
	req.Header.Set("Authorization", authorization)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Hasura-Role", role)
	res, err := c.HTTP.Do(req)
	if err != nil {
		return nil, errors.New("the data route did not answer")
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, maxCoreBody))
	if err != nil {
		return nil, errors.New("the data answer could not be read")
	}
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return nil, &CoreError{Status: res.StatusCode}
	}
	var answer struct {
		Data struct {
			Households []Household `json:"households"`
		} `json:"data"`
		Errors []struct{} `json:"errors"`
	}
	if err := json.Unmarshal(data, &answer); err != nil {
		return nil, errors.New("the data answer is not JSON")
	}
	if len(answer.Errors) > 0 || answer.Data.Households == nil {
		return nil, errors.New("the data route refused the households query") // Hasura answers 200 with "errors"
	}
	return answer.Data.Households, nil
}

// Notify sends an in-app notification to the roles of the cooperative.
func (c *CoreClient) Notify(ctx context.Context, who Caller, n Notification) error {
	audience := map[string]any{"roles": n.Roles}
	if len(n.Users) > 0 {
		audience = map[string]any{"users": n.Users}
	}
	body := map[string]any{
		"audience": audience,
		"title_vi": n.Title,
		"body_vi":  n.Body,
		"channels": []string{"in_app", "telegram"},
	}
	if n.Link != "" {
		body["link"] = n.Link
	}
	return c.do(ctx, who, http.MethodPost, "/notifications", body, nil)
}

// UploadFile is the two calls of an upload through the gateway (the app cannot reach the upload URL of POST /files).
func (c *CoreClient) UploadFile(ctx context.Context, who Caller, filename, contentType string, content []byte) (string, error) {
	if c.UploadHTTP != nil {
		upload := *c // the same key and address, the longer client
		upload.HTTP = c.UploadHTTP
		c = &upload
	}
	var created struct {
		Key string `json:"key"`
	}
	body := map[string]any{"filename": filename, "content_type": contentType, "size_bytes": len(content)}
	if err := c.do(ctx, who, http.MethodPost, "/files", body, &created); err != nil {
		return "", err
	}
	if created.Key == "" {
		return "", errors.New("the core gave no file key")
	}
	if err := c.send(ctx, who, http.MethodPut, "/files/content?"+url.Values{"key": {created.Key}}.Encode(), contentType, content, nil); err != nil {
		return "", err
	}
	return created.Key, nil
}

func (c *CoreClient) FileStatus(ctx context.Context, who Caller, key string) (string, error) {
	var answer struct {
		Status string `json:"status"`
	}
	if err := c.do(ctx, who, http.MethodGet, "/files/status?"+url.Values{"key": {key}}.Encode(), nil, &answer); err != nil {
		return "", err
	}
	return answer.Status, nil
}

func (c *CoreClient) FileContent(ctx context.Context, who Caller, key string) ([]byte, string, error) {
	data, header, err := c.exchange(ctx, who, http.MethodGet, "/files/content?"+url.Values{"key": {key}}.Encode(), "", nil, maxFileContent+1)
	if err != nil {
		return nil, "", err
	}
	if len(data) > maxFileContent {
		return nil, "", errors.New("the file is over the size the core serves")
	}
	return data, header.Get("Content-Type"), nil
}
