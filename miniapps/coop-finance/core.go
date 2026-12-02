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

// The core client of the plugin (docs/miniapps.md, section 10), the same shape as shrimp-farm's. Standard library only.

const (
	corePath    = "/api/internal/apps/core"
	coreTimeout = 5 * time.Second
	maxCoreBody = 1 << 20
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

// Core is what the plugin uses of the core; tests replace it with a fake.
type Core interface {
	RecordAudit(ctx context.Context, who Caller, op, subject string, details map[string]any) error
	// Emit sends one event to the core's event box (POST /events); the core stores it as app.coop-finance.<topic>.
	Emit(ctx context.Context, who Caller, topic, subject string, payload map[string]any) (int64, error)
	// Notify sends an in-app notification (and Telegram) to roles or to named users of the cooperative.
	Notify(ctx context.Context, who Caller, n Notification) error
	// Read asks another app for an amount through the core (GET /reads/<provider>/<name>) and decodes its JSON answer into out.
	Read(ctx context.Context, who Caller, provider, name string, query url.Values, out any) error
	// Households reads the households the signed-in user may see, through Hasura with the user's own token and role.
	Households(ctx context.Context, authorization, role string) ([]Household, error)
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
	if (who.Authorization == "") == (who.Htx == "") {
		return errors.New("a core call needs exactly one of Authorization (user mode) or Htx (app mode)")
	}
	if c.Secret == "" {
		return errors.New("DXOS_APP_GATEWAY_SECRET is not set")
	}
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.BaseURL+corePath+path, reader)
	if err != nil {
		return errors.New("could not build the core request") // the URL error would repeat the path, which can hold a code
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

// RecordAudit writes one event into the audit chain; the core adds the cooperative and the source.
func (c *CoreClient) RecordAudit(ctx context.Context, who Caller, op, subject string, details map[string]any) error {
	body := map[string]any{"op": op, "subject": subject, "details": details}
	return c.do(ctx, who, http.MethodPost, "/audit/events", body, nil)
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

// Emit sends one event to the core's event box (POST /events, core >= 1.32.0); the core stores it as
// app.coop-finance.<topic> for the cooperative of the call and answers its id.
func (c *CoreClient) Emit(ctx context.Context, who Caller, topic, subject string, payload map[string]any) (int64, error) {
	var answer struct {
		ID int64 `json:"id"`
	}
	err := c.do(ctx, who, http.MethodPost, "/events", map[string]any{"topic": topic, "subject": subject, "payload": payload}, &answer)
	return answer.ID, err
}

// Notification is the body of POST /notifications. The core takes either roles or users, never both, so one value names one audience.
type Notification struct {
	Roles []string
	Users []string
	Title string
	Body  string
	Link  string // inside /<role>/apps/coop-finance/..., no query string
}

// Notify sends an in-app notification and a Telegram message where the person linked one.
func (c *CoreClient) Notify(ctx context.Context, who Caller, n Notification) error {
	audience := map[string]any{"roles": n.Roles}
	if len(n.Users) > 0 {
		audience = map[string]any{"users": n.Users}
	}
	body := map[string]any{"audience": audience, "title_vi": n.Title, "body_vi": n.Body, "channels": []string{"in_app", "telegram"}}
	if n.Link != "" {
		body["link"] = n.Link
	}
	return c.do(ctx, who, http.MethodPost, "/notifications", body, nil)
}

// Read is a read of another app's amount through the core (app-core route /core/reads/<provider>/<name>): the core checks that
// this app declared the read and that both apps are on for the cooperative, then asks the provider. The answer is the provider's JSON.
func (c *CoreClient) Read(ctx context.Context, who Caller, provider, name string, query url.Values, out any) error {
	path := "/reads/" + url.PathEscape(provider) + "/" + url.PathEscape(name)
	if len(query) > 0 {
		path += "?" + query.Encode()
	}
	return c.do(ctx, who, http.MethodGet, path, nil, out)
}
