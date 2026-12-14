package apiserver

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"
	"unicode"

	"crimsonledger/internal/store"
)

// selfKeyWindow is how long one address must wait between two self-service keys of the same scope.
const selfKeyWindow = 24 * time.Hour

type selfKeyRequest struct {
	Scope string `json:"scope"`
	Label string `json:"label"`
}

type selfKeyResponse struct {
	KeyID         string `json:"keyId"`
	Key           string `json:"key"`
	Scope         Scope  `json:"scope"`
	CreatedAt     int64  `json:"createdAt"`
	NextAllowedAt int64  `json:"nextAllowedAt"`
}

// handleSelfKey is POST /v1/keys/self: one new key per address and scope per day. A valid key sent in Authorization is
// revoked (kept in the key history) when its replacement is made; without one nothing is revoked. Disabled unless
// Options.SelfKeys is set.
func (s *server) handleSelfKey(w http.ResponseWriter, r *http.Request) {
	if !s.opts.SelfKeys {
		writeError(w, r, http.StatusForbidden, codeSelfKeysDisabled, "this server does not hand out keys")
		return
	}
	if !isJSON(r.Header.Get("Content-Type")) {
		writeError(w, r, http.StatusUnsupportedMediaType, codeUnsupportedMedia, "send application/json")
		return
	}
	var req selfKeyRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil {
		writeError(w, r, http.StatusBadRequest, codeInvalidRequest, "body must be {\"scope\":\"ingest\"|\"view\",\"label\":\"...\"}")
		return
	}
	scope := Scope(req.Scope)
	if scope != ScopeIngest && scope != ScopeView {
		writeError(w, r, http.StatusBadRequest, codeInvalidRequest, "scope must be ingest or view")
		return
	}
	label := cleanLabel(req.Label)
	oldID, ok := s.callerKey(w, r, scope)
	if !ok {
		return
	}
	now := s.now()
	token, rec, err := GenerateKey(scope, s.pepper, rand.Reader, now, 0)
	if err != nil {
		s.internal(w, r, err)
		return
	}
	rec.Label = label
	ctx, cancel := context.WithTimeout(r.Context(), storeTimeout)
	defer cancel()
	err = s.store.Keys().Rotate(ctx, store.RotateInput{New: rec, OldID: oldID, IPHash: s.ipHash(clientIPFrom(r.Context())), Now: now, Window: selfKeyWindow})
	var limited *store.RateLimitedError
	switch {
	case errors.As(err, &limited):
		w.Header().Set("Retry-After", strconv.Itoa(max(1, int(limited.Next.Sub(now).Seconds()))))
		w.Header().Set("Content-Type", jsonContentType)
		w.WriteHeader(http.StatusTooManyRequests)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": codeKeyRateLimited,
			"message": "you can generate one key per day", "requestId": requestIDOf(r), "nextAllowedAt": limited.Next.UnixMilli()}})
		return
	case errors.Is(err, store.ErrUnsupported):
		writeError(w, r, http.StatusNotImplemented, codeInternal, "this database cannot create keys through the API")
		return
	case err != nil:
		s.storeError(w, r, err)
		return
	}
	if oldID != "" {
		s.keys.forget(oldID)
	}
	s.log.Info("self key created", "requestId", requestIDOf(r), "keyId", rec.ID, "scope", string(scope), "replaced", oldID)
	writeJSON(w, http.StatusCreated, selfKeyResponse{KeyID: rec.ID, Key: token, Scope: scope, CreatedAt: now.UnixMilli(), NextAllowedAt: now.Add(selfKeyWindow).UnixMilli()})
}

// callerKey authenticates the optional bearer key. ok is false when it already answered (a bad key is a 401, never
// silently ignored, so a typo cannot mint an unrelated key).
func (s *server) callerKey(w http.ResponseWriter, r *http.Request, scope Scope) (id string, ok bool) {
	token, present := bearer(r.Header.Get("Authorization"))
	if !present {
		return "", true
	}
	p, err := s.principal(r.Context(), token, true, scope)
	switch {
	case err == nil:
		return p.KeyID, true
	case errors.Is(err, errUnauthorized):
		s.locks.record(clientIPFrom(r.Context()))
		w.Header().Set("WWW-Authenticate", "Bearer")
		writeError(w, r, http.StatusUnauthorized, codeUnauthorized, "missing or invalid API key")
	case errors.Is(err, ErrWrongScope):
		writeError(w, r, http.StatusForbidden, codeForbidden, "this key has a different scope than the one requested")
	case errors.Is(err, ErrKeyDisabled), errors.Is(err, ErrKeyExpired):
		writeError(w, r, http.StatusForbidden, codeKeyDisabled, "this key is disabled or expired")
	default:
		s.internal(w, r, err)
	}
	return "", false
}

// ipHash is a keyed hash of the client address: the database never holds an address.
func (s *server) ipHash(ip string) string {
	m := hmac.New(sha256.New, s.pepper)
	m.Write([]byte("self-key-ip|" + ip))
	return hex.EncodeToString(m.Sum(nil))[:32]
}

// cleanLabel keeps a short printable label ("self" when empty).
func cleanLabel(l string) string {
	out := make([]rune, 0, 32)
	for _, r := range l {
		if len(out) == 32 {
			break
		}
		if unicode.IsPrint(r) && !unicode.IsControl(r) && r != '<' && r != '>' {
			out = append(out, r)
		}
	}
	if len(out) == 0 {
		return "self"
	}
	return string(out)
}
