package sqlitestore

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"crimsonledger/internal/store"
)

// Rotate implements store.KeyStore in one transaction (SQLite serialises writers, so two racing calls cannot both pass
// the rate-limit check).
func (k *keyStore) Rotate(ctx context.Context, in store.RotateInput) error {
	tx, err := k.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("rotate key: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	scope := string(in.New.Scope)
	var last int64
	switch err := tx.QueryRowContext(ctx, `SELECT last_at FROM key_limits WHERE ip_hash = ? AND scope = ?`, in.IPHash, scope).Scan(&last); {
	case errors.Is(err, sql.ErrNoRows):
	case err != nil:
		return fmt.Errorf("rotate key: %w", err)
	default:
		if next := time.UnixMilli(last).Add(in.Window); in.Now.Before(next) {
			return &store.RateLimitedError{Next: next}
		}
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO api_keys (`+keyCols+`, ip_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		in.New.ID, scope, in.New.Label, in.New.Hash, toMillis(in.New.CreatedAt), nullMillis(in.New.ExpiresAt), 0, nil, in.IPHash); err != nil {
		return fmt.Errorf("rotate key: insert: %w", err)
	}
	if in.OldID != "" {
		const move = `INSERT INTO key_history (key_id, scope, label, created_at, revoked_at, revoked_by, replaced_by, ip_hash)
			SELECT id, scope, label, created_at, ?, 'self-rotation', ?, ? FROM api_keys WHERE id = ?`
		if _, err := tx.ExecContext(ctx, move, toMillis(in.Now), in.New.ID, in.IPHash, in.OldID); err != nil {
			return fmt.Errorf("rotate key: history: %w", err)
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM api_keys WHERE id = ?`, in.OldID); err != nil {
			return fmt.Errorf("rotate key: revoke: %w", err)
		}
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO key_limits (ip_hash, scope, last_at) VALUES (?, ?, ?)
		ON CONFLICT (ip_hash, scope) DO UPDATE SET last_at = excluded.last_at`, in.IPHash, scope, toMillis(in.Now)); err != nil {
		return fmt.Errorf("rotate key: limit: %w", err)
	}
	return tx.Commit()
}

// History lists revoked keys, newest first.
func (k *keyStore) History(ctx context.Context) ([]store.KeyHistoryRecord, error) {
	rows, err := k.db.QueryContext(ctx, `SELECT key_id, scope, label, created_at, revoked_at, revoked_by, replaced_by, ip_hash
		FROM key_history ORDER BY revoked_at DESC, key_id`)
	if err != nil {
		return nil, fmt.Errorf("key history: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []store.KeyHistoryRecord
	for rows.Next() {
		var h store.KeyHistoryRecord
		var created, revoked int64
		if err := rows.Scan(&h.KeyID, &h.Scope, &h.Label, &created, &revoked, &h.RevokedBy, &h.ReplacedBy, &h.IPHash); err != nil {
			return nil, fmt.Errorf("key history: %w", err)
		}
		h.CreatedAt, h.RevokedAt = time.UnixMilli(created), time.UnixMilli(revoked)
		out = append(out, h)
	}
	return out, rows.Err()
}
