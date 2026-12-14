package dynamostore

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"

	"crimsonledger/internal/store"
)

type keyStore struct{ s *Store }

// Keys returns the API key store.
func (s *Store) Keys() store.KeyStore { return keyStore{s} }

// Put adds a key; ErrConflict if the id exists. Keys are indexed on GSI1 (partition KEYS) so List needs no Scan.
func (k keyStore) Put(ctx context.Context, r store.KeyRecord) error {
	it := keyItem(r)
	_, err := k.s.db.PutItem(ctx, &dynamodb.PutItemInput{TableName: table(k.s), Item: it, ConditionExpression: aws.String("attribute_not_exists(PK)")})
	if isConditionFailed(err) {
		return fmt.Errorf("put key %s: %w", r.ID, store.ErrConflict)
	}
	if err != nil {
		return fmt.Errorf("put key %s: %w", r.ID, mapError(err))
	}
	return nil
}

func keyItem(r store.KeyRecord) item {
	it := key(apiKeyPK(r.ID), skNone)
	it["sc"], it["lb"], it["hs"] = str(string(r.Scope)), str(r.Label), bin(r.Hash)
	it["ca"], it["dis"] = num(r.CreatedAt.UnixMilli()), &types.AttributeValueMemberBOOL{Value: r.Disabled}
	it["GSI1PK"], it["GSI1SK"] = str(keyAPIKeys), str(apiKeyIndexSK(r.CreatedAt.UnixMilli(), r.ID))
	if r.ExpiresAt != nil {
		it["ea"] = num(r.ExpiresAt.UnixMilli())
	}
	if r.LastUsedAt != nil {
		it["lu"] = num(r.LastUsedAt.UnixMilli())
	}
	return it
}

// Get returns a key; ErrNotFound if the id is unknown.
func (k keyStore) Get(ctx context.Context, id string) (store.KeyRecord, error) {
	res, err := k.s.db.GetItem(ctx, &dynamodb.GetItemInput{TableName: table(k.s), Key: key(apiKeyPK(id), skNone), ConsistentRead: aws.Bool(true)})
	if err != nil {
		return store.KeyRecord{}, fmt.Errorf("get key %s: %w", id, mapError(err))
	}
	if len(res.Item) == 0 {
		return store.KeyRecord{}, fmt.Errorf("get key %s: %w", id, store.ErrNotFound)
	}
	return keyFromItem(res.Item), nil
}

// List returns every key, oldest first.
func (k keyStore) List(ctx context.Context) ([]store.KeyRecord, error) {
	items, err := k.s.queryAll(ctx, &dynamodb.QueryInput{
		IndexName: aws.String(indexName), KeyConditionExpression: aws.String("GSI1PK = :p"),
		ExpressionAttributeValues: item{":p": str(keyAPIKeys)},
	}, 0)
	if err != nil {
		return nil, fmt.Errorf("list keys: %w", err)
	}
	out := make([]store.KeyRecord, 0, len(items))
	for _, it := range items {
		out = append(out, keyFromItem(it))
	}
	return out, nil
}

// SetDisabled revokes or restores a key.
func (k keyStore) SetDisabled(ctx context.Context, id string, disabled bool) error {
	_, err := k.s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: table(k.s), Key: key(apiKeyPK(id), skNone), UpdateExpression: aws.String("SET dis = :d"),
		ConditionExpression:       aws.String("attribute_exists(PK)"),
		ExpressionAttributeValues: item{":d": &types.AttributeValueMemberBOOL{Value: disabled}},
	})
	if isConditionFailed(err) {
		return fmt.Errorf("update key %s: %w", id, store.ErrNotFound)
	}
	if err != nil {
		return fmt.Errorf("update key %s: %w", id, mapError(err))
	}
	return nil
}

// Touch records last-used at most once a minute per key, which keeps the write cost of authenticating requests near zero.
func (k keyStore) Touch(ctx context.Context, id string, now time.Time) error {
	_, err := k.s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: table(k.s), Key: key(apiKeyPK(id), skNone), UpdateExpression: aws.String("SET lu = :now"),
		ConditionExpression:                 aws.String("attribute_exists(PK) AND (attribute_not_exists(lu) OR lu < :cutoff)"),
		ExpressionAttributeValues:           item{":now": num(now.UnixMilli()), ":cutoff": num(now.Add(-touchInterval).UnixMilli())},
		ReturnValuesOnConditionCheckFailure: types.ReturnValuesOnConditionCheckFailureAllOld,
	})
	if isConditionFailed(err) {
		if len(conditionOldItem(err)) == 0 {
			return fmt.Errorf("touch key %s: %w", id, store.ErrNotFound)
		}
		return nil // used less than a minute ago: nothing to write
	}
	if err != nil {
		return fmt.Errorf("touch key %s: %w", id, mapError(err))
	}
	return nil
}

func keyFromItem(it item) store.KeyRecord {
	r := store.KeyRecord{
		ID: getStr(it, "PK")[len(prefixKey):], Scope: store.Scope(getStr(it, "sc")), Label: getStr(it, "lb"),
		Hash: getBytes(it, "hs"), CreatedAt: time.UnixMilli(getInt(it, "ca")).UTC(),
	}
	if v, ok := it["dis"].(*types.AttributeValueMemberBOOL); ok {
		r.Disabled = v.Value
	}
	if has(it, "ea") {
		t := time.UnixMilli(getInt(it, "ea")).UTC()
		r.ExpiresAt = &t
	}
	if has(it, "lu") {
		t := time.UnixMilli(getInt(it, "lu")).UTC()
		r.LastUsedAt = &t
	}
	return r
}

// Rotate creates in.New and records the rate limit in one transaction; when the caller's old key exists it is disabled
// (kept, as the public role may not delete) and a history item is written in the same transaction.
func (k keyStore) Rotate(ctx context.Context, in store.RotateInput) error {
	scope := string(in.New.Scope)
	limPK := keyLimitPK(in.IPHash, scope)
	nowMs := in.Now.UnixMilli()
	newKey := keyItem(in.New)
	newKey["ip"] = str(in.IPHash)
	items := []types.TransactWriteItem{
		{Put: &types.Put{TableName: table(k.s), Item: newKey, ConditionExpression: aws.String("attribute_not_exists(PK)")}},
		{Put: &types.Put{
			TableName: table(k.s), Item: item{"PK": str(limPK), "SK": str(skNone), "la": num(nowMs), "ttl": num(in.Now.Add(in.Window).Unix() + 3600)},
			ConditionExpression:       aws.String("attribute_not_exists(PK) OR la <= :cutoff"),
			ExpressionAttributeValues: item{":cutoff": num(in.Now.Add(-in.Window).UnixMilli())},
		}},
	}
	if in.OldID != "" {
		old, err := k.Get(ctx, in.OldID)
		switch {
		case err == nil:
			hist := key(keyHistoryPK(old.ID), skNone)
			hist["sc"], hist["lb"], hist["ca"], hist["ra"] = str(string(old.Scope)), str(old.Label), num(old.CreatedAt.UnixMilli()), num(nowMs)
			hist["rb"], hist["rp"], hist["ih"] = str("self-rotation"), str(in.New.ID), str(in.IPHash)
			hist["GSI1PK"], hist["GSI1SK"] = str(keyHistories), str(apiKeyIndexSK(nowMs, old.ID))
			items = append(items,
				types.TransactWriteItem{Update: &types.Update{
					TableName: table(k.s), Key: key(apiKeyPK(old.ID), skNone), UpdateExpression: aws.String("SET dis = :t"),
					ConditionExpression: aws.String("attribute_exists(PK)"), ExpressionAttributeValues: item{":t": &types.AttributeValueMemberBOOL{Value: true}},
				}},
				types.TransactWriteItem{Put: &types.Put{TableName: table(k.s), Item: hist}})
		case errors.Is(err, store.ErrNotFound):
		default:
			return fmt.Errorf("rotate key: %w", err)
		}
	}
	_, err := k.s.db.TransactWriteItems(ctx, &dynamodb.TransactWriteItemsInput{TransactItems: items})
	var tc *types.TransactionCanceledException
	if errors.As(err, &tc) {
		if reasonIs(tc, 1, "ConditionalCheckFailed") {
			return k.rateLimited(ctx, limPK, in.Window)
		}
		if reasonIs(tc, 0, "ConditionalCheckFailed") {
			return fmt.Errorf("rotate key %s: %w", in.New.ID, store.ErrConflict)
		}
	}
	if err != nil {
		return fmt.Errorf("rotate key: %w", mapError(err))
	}
	return nil
}

func reasonIs(tc *types.TransactionCanceledException, i int, code string) bool {
	return i < len(tc.CancellationReasons) && aws.ToString(tc.CancellationReasons[i].Code) == code
}

// rateLimited reads when the blocking limit entry allows the next key.
func (k keyStore) rateLimited(ctx context.Context, limPK string, window time.Duration) error {
	res, err := k.s.db.GetItem(ctx, &dynamodb.GetItemInput{TableName: table(k.s), Key: key(limPK, skNone), ConsistentRead: aws.Bool(true)})
	if err != nil {
		return fmt.Errorf("rotate key: %w", mapError(err))
	}
	return &store.RateLimitedError{Next: time.UnixMilli(getInt(res.Item, "la")).Add(window)}
}

// History lists replaced keys, newest first.
func (k keyStore) History(ctx context.Context) ([]store.KeyHistoryRecord, error) {
	items, err := k.s.queryAll(ctx, &dynamodb.QueryInput{
		IndexName: aws.String(indexName), KeyConditionExpression: aws.String("GSI1PK = :p"), ScanIndexForward: aws.Bool(false),
		ExpressionAttributeValues: item{":p": str(keyHistories)},
	}, 0)
	if err != nil {
		return nil, fmt.Errorf("key history: %w", err)
	}
	out := make([]store.KeyHistoryRecord, 0, len(items))
	for _, it := range items {
		out = append(out, store.KeyHistoryRecord{
			KeyID: getStr(it, "PK")[len(prefixKeyHist):], Scope: getStr(it, "sc"), Label: getStr(it, "lb"), RevokedBy: getStr(it, "rb"),
			ReplacedBy: getStr(it, "rp"), IPHash: getStr(it, "ih"),
			CreatedAt: time.UnixMilli(getInt(it, "ca")).UTC(), RevokedAt: time.UnixMilli(getInt(it, "ra")).UTC(),
		})
	}
	return out, nil
}
