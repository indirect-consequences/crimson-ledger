package dynamostore

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"

	"crimsonledger/internal/store"
)

// rotateAPI fakes the three calls Rotate makes: it holds items by PK and refuses the transaction when the limit item is too recent.
type rotateAPI struct {
	api
	items map[string]item
	sent  []types.TransactWriteItem
}

func (f *rotateAPI) GetItem(_ context.Context, in *dynamodb.GetItemInput, _ ...func(*dynamodb.Options)) (*dynamodb.GetItemOutput, error) {
	return &dynamodb.GetItemOutput{Item: f.items[getStr(in.Key, "PK")]}, nil
}

func (f *rotateAPI) TransactWriteItems(_ context.Context, in *dynamodb.TransactWriteItemsInput, _ ...func(*dynamodb.Options)) (*dynamodb.TransactWriteItemsOutput, error) {
	f.sent = in.TransactItems
	lim := in.TransactItems[1].Put
	if old, ok := f.items[getStr(lim.Item, "PK")]; ok && getInt(old, "la") > getInt(lim.ExpressionAttributeValues, ":cutoff") {
		return nil, &types.TransactionCanceledException{CancellationReasons: []types.CancellationReason{{Code: aws.String("None")}, {Code: aws.String("ConditionalCheckFailed")}}}
	}
	for _, t := range in.TransactItems {
		if t.Put != nil {
			f.items[getStr(t.Put.Item, "PK")] = t.Put.Item
		}
	}
	return &dynamodb.TransactWriteItemsOutput{}, nil
}

func TestRotate_LimitsPerAddressAndRecordsHistory(t *testing.T) {
	now := time.UnixMilli(1_800_000_000_000)
	f := &rotateAPI{items: map[string]item{}}
	ks := newWithAPI(f, "t").Keys()
	old := store.KeyRecord{ID: "oldkey01", Scope: store.ScopeView, Label: "me", Hash: []byte{1}, CreatedAt: now.Add(-time.Hour)}
	f.items[apiKeyPK(old.ID)] = keyItem(old)

	in := store.RotateInput{New: store.KeyRecord{ID: "newkey01", Scope: store.ScopeView, Hash: []byte{2}, CreatedAt: now}, OldID: old.ID, IPHash: "ip1", Now: now, Window: 24 * time.Hour}
	if err := ks.Rotate(context.Background(), in); err != nil {
		t.Fatalf("Rotate: %v", err)
	}
	if len(f.sent) != 4 || f.sent[2].Update == nil || f.sent[3].Put == nil {
		t.Fatalf("want new key, limit, old-key disable and history in one transaction, got %d items", len(f.sent))
	}
	in.New.ID, in.OldID, in.Now = "newkey02", "newkey01", now.Add(time.Hour)
	var limited *store.RateLimitedError
	if err := ks.Rotate(context.Background(), in); !errors.As(err, &limited) || !limited.Next.Equal(now.Add(24*time.Hour)) {
		t.Fatalf("second key within a day = %v, want RateLimitedError at %v", err, now.Add(24*time.Hour))
	}
}
