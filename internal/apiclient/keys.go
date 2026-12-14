package apiclient

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

)

// GeneratedKey is the answer of POST /v1/keys/self. Key is the secret and is shown only once.
type GeneratedKey struct {
	KeyID         string `json:"keyId"`
	Key           string `json:"key"`
	Scope         string `json:"scope"`
	CreatedAt     int64  `json:"createdAt"`
	NextAllowedAt int64  `json:"nextAllowedAt"`
}

// NextAllowed is when another key may be generated.
func (g GeneratedKey) NextAllowed() time.Time { return time.UnixMilli(g.NextAllowedAt) }

// GenerateKey asks the server for a new key of the given scope. The client's current key (if any) is sent as the bearer
// token and is revoked by the server. It is never retried; a 429 comes back as an *APIError with Code "key_rate_limited".
func (c *Client) GenerateKey(ctx context.Context, scope, label string) (GeneratedKey, error) {
	body, err := json.Marshal(map[string]string{"scope": scope, "label": label})
	if err != nil {
		return GeneratedKey{}, errors.New("could not encode the request")
	}
	var g GeneratedKey
	_, err = c.do(ctx, call{method: http.MethodPost, path: "/v1/keys/self", body: body, once: true}, &g)
	return g, err
}

