package dynamostore

import (
	"context"
	"errors"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"

	"crimsonledger/internal/domain"
	"crimsonledger/internal/store"
)

// layerFake is just enough DynamoDB for recordLayer: items by PK|SK, the three condition strings the code uses, and hooks
// to make a transaction fail (a racing writer, throttling) or lose its answer after committing.
type layerFake struct {
	api
	items      map[string]item
	cancels    []func(f *layerFake) []types.CancellationReason // consumed one per TransactWriteItems call
	loseAnswer bool                                            // the next successful transaction commits but reports a network error
	transacts  int
}

func newLayerFake() *layerFake { return &layerFake{items: map[string]item{}} }

func k(it item) string { return getStr(it, "PK") + "|" + getStr(it, "SK") }

func (f *layerFake) GetItem(_ context.Context, in *dynamodb.GetItemInput, _ ...func(*dynamodb.Options)) (*dynamodb.GetItemOutput, error) {
	return &dynamodb.GetItemOutput{Item: f.items[k(in.Key)]}, nil
}

func (f *layerFake) UpdateItem(_ context.Context, in *dynamodb.UpdateItemInput, _ ...func(*dynamodb.Options)) (*dynamodb.UpdateItemOutput, error) {
	it := f.items[k(in.Key)]
	t := in.ExpressionAttributeValues[":t"]
	switch aws.ToString(in.ConditionExpression) {
	case "ls < :t":
		if getInt(it, "ls") >= getInt(item{"x": t}, "x") {
			return nil, &types.ConditionalCheckFailedException{}
		}
		it["ls"] = t
	case "fs > :t":
		if getInt(it, "fs") <= getInt(item{"x": t}, "x") {
			return nil, &types.ConditionalCheckFailedException{}
		}
		it["fs"] = t
	}
	return &dynamodb.UpdateItemOutput{}, nil
}

func (f *layerFake) TransactWriteItems(_ context.Context, in *dynamodb.TransactWriteItemsInput, _ ...func(*dynamodb.Options)) (*dynamodb.TransactWriteItemsOutput, error) {
	f.transacts++
	if len(f.cancels) > 0 {
		next := f.cancels[0]
		f.cancels = f.cancels[1:]
		if reasons := next(f); reasons != nil {
			return nil, &types.TransactionCanceledException{CancellationReasons: reasons}
		}
	}
	upd, put := in.TransactItems[0].Update, in.TransactItems[1].Put
	ctr := f.items[k(upd.Key)]
	switch aws.ToString(upd.ConditionExpression) {
	case "attribute_not_exists(n)":
		if ctr != nil {
			return nil, &types.TransactionCanceledException{CancellationReasons: ccf(0)}
		}
	case "n = :cur":
		if ctr == nil || getInt(ctr, "n") != getInt(item{"x": upd.ExpressionAttributeValues[":cur"]}, "x") {
			return nil, &types.TransactionCanceledException{CancellationReasons: ccf(0)}
		}
	}
	if f.items[k(put.Item)] != nil {
		return nil, &types.TransactionCanceledException{CancellationReasons: ccf(1)}
	}
	n := getInt(item{"x": upd.ExpressionAttributeValues[":next"]}, "x")
	f.items[k(upd.Key)] = item{"PK": upd.Key["PK"], "SK": upd.Key["SK"], "n": num(n)}
	f.items[k(put.Item)] = put.Item
	if f.loseAnswer {
		f.loseAnswer = false
		return nil, errors.New("connection reset")
	}
	return &dynamodb.TransactWriteItemsOutput{}, nil
}

func ccf(failed ...int) []types.CancellationReason {
	r := []types.CancellationReason{{Code: aws.String("None")}, {Code: aws.String("None")}}
	for _, i := range failed {
		r[i].Code = aws.String("ConditionalCheckFailed")
	}
	return r
}

func layerStore(f *layerFake) *Store { return noSleep(newWithAPI(f, "t")) }

func labelOf(f *layerFake, rs domain.Ruleset, layer string) int64 {
	return getInt(f.items["L#"+string(rs)+"|"+layer], "lyn")
}

func TestRecordLayer_NumbersLayersPerServer(t *testing.T) {
	f := newLayerFake()
	s := layerStore(f)
	for _, l := range []string{"6835-11", "6835-12", "7000-3"} {
		if err := s.recordLayer(context.Background(), domain.RulesetPvP, l, 10, 20); err != nil {
			t.Fatal(err)
		}
	}
	if a, b, c := labelOf(f, "pvp", "6835-11"), labelOf(f, "pvp", "6835-12"), labelOf(f, "pvp", "7000-3"); a != 1 || b != 2 || c != 1 {
		t.Errorf("labels = %d %d %d; want 1 2 1", a, b, c)
	}
}

func TestRecordLayer_KnownLayerOnlyWidens(t *testing.T) {
	f := newLayerFake()
	s := layerStore(f)
	ctx := context.Background()
	_ = s.recordLayer(ctx, "pvp", "6835-11", 100, 200)
	n := f.transacts
	if err := s.recordLayer(ctx, "pvp", "6835-11", 50, 300); err != nil {
		t.Fatal(err)
	}
	row := f.items["L#pvp|6835-11"]
	if f.transacts != n || getInt(row, "fs") != 50 || getInt(row, "ls") != 300 || getInt(row, "lyn") != 1 {
		t.Errorf("row = fs %d ls %d lyn %d, transactions %d->%d", getInt(row, "fs"), getInt(row, "ls"), getInt(row, "lyn"), n, f.transacts)
	}
	if err := s.recordLayer(ctx, "pvp", "6835-11", 60, 250); err != nil || getInt(f.items["L#pvp|6835-11"], "ls") != 300 {
		t.Errorf("a ping inside the known window must change nothing: %v", err)
	}
}

// Two creators race: the loser fails BOTH conditions (the counter moved and the row exists). It must take the
// "known layer" branch on its next attempt instead of retrying the create until it gives up.
func TestRecordLayer_RaceLoserBothConditionsFail(t *testing.T) {
	f := newLayerFake()
	s := layerStore(f)
	f.cancels = []func(*layerFake) []types.CancellationReason{func(f *layerFake) []types.CancellationReason {
		_ = layerStore(f).recordLayer(context.Background(), "pvp", "6835-11", 5, 6) // the winner commits first
		return ccf(0, 1)
	}}
	if err := s.recordLayer(context.Background(), "pvp", "6835-11", 10, 20); err != nil {
		t.Fatal(err)
	}
	if labelOf(f, "pvp", "6835-11") != 1 || getInt(f.items["L#pvp|6835-11"], "ls") != 20 || getInt(f.items["L#pvp|6835-11"], "fs") != 5 {
		t.Errorf("row after race = %+v", f.items["L#pvp|6835-11"])
	}
}

func TestRecordLayer_GivesUpWithErrUnavailable(t *testing.T) {
	f := newLayerFake()
	for i := 0; i < maxLayerTries; i++ {
		f.cancels = append(f.cancels, func(*layerFake) []types.CancellationReason {
			return []types.CancellationReason{{Code: aws.String("TransactionConflict")}, {Code: aws.String("None")}}
		})
	}
	if err := layerStore(f).recordLayer(context.Background(), "pvp", "6835-11", 1, 2); !errors.Is(err, store.ErrUnavailable) {
		t.Errorf("err = %v; want ErrUnavailable", err)
	}
}

func TestRecordLayer_ThrottledTransactionIsUnavailableAtOnce(t *testing.T) {
	f := newLayerFake()
	f.cancels = []func(*layerFake) []types.CancellationReason{func(*layerFake) []types.CancellationReason {
		return []types.CancellationReason{{Code: aws.String("ThrottlingError")}, {Code: aws.String("None")}}
	}}
	err := layerStore(f).recordLayer(context.Background(), "pvp", "6835-11", 1, 2)
	if !errors.Is(err, store.ErrUnavailable) || f.transacts != 1 {
		t.Errorf("err = %v after %d transactions; want ErrUnavailable after 1", err, f.transacts)
	}
}

// The transaction commits but the answer is lost: the caller errors, and the retried ping must not hand out a second number.
func TestRecordLayer_RetryAfterLostAnswerDoesNotRenumber(t *testing.T) {
	f := newLayerFake()
	s := layerStore(f)
	f.loseAnswer = true
	if err := s.recordLayer(context.Background(), "pvp", "6835-11", 1, 2); err == nil {
		t.Fatal("the lost answer must surface as an error")
	}
	if err := s.recordLayer(context.Background(), "pvp", "6835-11", 1, 2); err != nil {
		t.Fatal(err)
	}
	if labelOf(f, "pvp", "6835-11") != 1 || getInt(f.items["LS#pvp#6835|-"], "n") != 1 || f.transacts != 1 {
		t.Errorf("label %d, counter %d, transactions %d", labelOf(f, "pvp", "6835-11"), getInt(f.items["LS#pvp#6835|-"], "n"), f.transacts)
	}
}

func TestRecordLayers_NotesPingFixAndKillLayers(t *testing.T) {
	f := newLayerFake()
	p := domain.Ping{Ruleset: domain.RulesetPvP, SentAt: 100, Layer: "6835-11",
		Contacts: []domain.Contact{{GUID: "Player-1-AAAA", Fixes: []domain.Fix{{T: 90}, {T: 95, Layer: "6835-12"}}}},
		Kills:    []domain.Kill{{T: 80, Layer: "7000-3"}}}
	if err := layerStore(f).recordLayers(context.Background(), p); err != nil {
		t.Fatal(err)
	}
	for _, l := range []string{"6835-11", "6835-12", "7000-3"} {
		if labelOf(f, "pvp", l) == 0 {
			t.Errorf("layer %s was not recorded", l)
		}
	}
	if got := getInt(f.items["L#pvp|6835-11"], "fs"); got != 90 {
		t.Errorf("first seen of 6835-11 = %d; want 90 (the fix inherits the ping layer)", got)
	}
}
