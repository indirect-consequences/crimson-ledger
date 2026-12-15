package dynamostore

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb"
	"github.com/aws/aws-sdk-go-v2/service/dynamodb/types"

	"crimsonledger/internal/domain"
	"crimsonledger/internal/store"
)

const (
	// maxLayerRows bounds the layers listed for one ruleset.
	maxLayerRows = 1000
	// maxLayerTries bounds the attempts to register one new layer (racing writers, throttling).
	maxLayerTries = 4
)

// layerOf is the layer of a fix: its own, else the ping's.
func layerOf(fixLayer, pingLayer string) string {
	if fixLayer != "" {
		return fixLayer
	}
	return pingLayer
}

// recordLayers registers every layer the ping mentions (ping, fixes and kills): a new layer takes the next label number
// of its server, an old one only widens its first/last seen. Idempotent, so a retried ping changes nothing.
func (s *Store) recordLayers(ctx context.Context, p domain.Ping) error {
	lo, hi := map[string]int64{}, map[string]int64{}
	note := func(l string, t int64) {
		if l == "" {
			return
		}
		if old, ok := lo[l]; !ok || t < old {
			lo[l] = t
		}
		if t > hi[l] {
			hi[l] = t
		}
	}
	note(p.Layer, p.SentAt)
	for _, c := range p.Contacts {
		for _, f := range c.Fixes {
			note(layerOf(f.Layer, p.Layer), f.T)
		}
	}
	for _, k := range p.Kills {
		note(layerOf(k.Layer, p.Layer), k.T)
	}
	for l := range lo {
		if err := s.recordLayer(ctx, p.Ruleset, l, lo[l], hi[l]); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) getConsistent(ctx context.Context, pk, sk string) (item, error) {
	res, err := s.db.GetItem(ctx, &dynamodb.GetItemInput{TableName: table(s), Key: key(pk, sk), ConsistentRead: aws.Bool(true)})
	if err != nil {
		return nil, mapError(err)
	}
	return res.Item, nil
}

func (s *Store) recordLayer(ctx context.Context, rs domain.Ruleset, layer string, lo, hi int64) error {
	server, _, _ := strings.Cut(layer, "-")
	for attempt := 0; attempt < maxLayerTries; attempt++ {
		row, err := s.getConsistent(ctx, layerPK(rs), layer)
		if err != nil {
			return fmt.Errorf("record layer %s: %w", layer, err)
		}
		if len(row) > 0 { // known layer (or a racing writer just created it): only widen its seen times
			return s.widenLayer(ctx, rs, layer, row, lo, hi)
		}
		ctr, err := s.getConsistent(ctx, layerSeqPK(rs, server), skNone)
		if err != nil {
			return fmt.Errorf("record layer %s: %w", layer, err)
		}
		cur := getInt(ctr, "n")
		cond, vals := "attribute_not_exists(n)", item{":next": num(cur + 1)}
		if cur > 0 {
			cond, vals[":cur"] = "n = :cur", num(cur)
		}
		row = key(layerPK(rs), layer)
		row["lyn"], row["fs"], row["ls"] = num(cur+1), num(lo), num(hi)
		_, err = s.db.TransactWriteItems(ctx, &dynamodb.TransactWriteItemsInput{TransactItems: []types.TransactWriteItem{
			{Update: &types.Update{TableName: table(s), Key: key(layerSeqPK(rs, server), skNone), UpdateExpression: aws.String("SET n = :next"),
				ConditionExpression: aws.String(cond), ExpressionAttributeValues: vals}},
			{Put: &types.Put{TableName: table(s), Item: row, ConditionExpression: aws.String("attribute_not_exists(PK)")}},
		}})
		var tc *types.TransactionCanceledException
		switch {
		case err == nil:
			return nil
		case errors.As(err, &tc):
			// Racing creators fail BOTH conditions; the next attempt re-reads the row first and takes the "known layer" branch.
			if throttledReason(tc) {
				return fmt.Errorf("record layer %s: %w: %w", layer, store.ErrUnavailable, err)
			}
			if err := s.sleep(ctx, time.Duration(attempt+1)*20*time.Millisecond+jitter(20*time.Millisecond)); err != nil {
				return err
			}
		default:
			return fmt.Errorf("record layer %s: %w", layer, mapError(err))
		}
	}
	return fmt.Errorf("record layer %s: %w", layer, store.ErrUnavailable)
}

// throttledReason reports whether a cancelled transaction was refused for lack of capacity.
func throttledReason(tc *types.TransactionCanceledException) bool {
	for _, r := range tc.CancellationReasons {
		switch aws.ToString(r.Code) {
		case "ThrottlingError", "ProvisionedThroughputExceeded", "RequestLimitExceeded":
			return true
		}
	}
	return false
}

// widenLayer moves last seen forward and first seen back, writing nothing when the row already covers the ping.
func (s *Store) widenLayer(ctx context.Context, rs domain.Ruleset, layer string, row item, lo, hi int64) error {
	if hi > getInt(row, "ls") {
		if err := s.condSet(ctx, rs, layer, "SET ls = :t", "ls < :t", hi); err != nil {
			return err
		}
	}
	if lo < getInt(row, "fs") {
		return s.condSet(ctx, rs, layer, "SET fs = :t", "fs > :t", lo)
	}
	return nil
}

func (s *Store) condSet(ctx context.Context, rs domain.Ruleset, layer, expr, cond string, t int64) error {
	_, err := s.db.UpdateItem(ctx, &dynamodb.UpdateItemInput{
		TableName: table(s), Key: key(layerPK(rs), layer), UpdateExpression: aws.String(expr),
		ConditionExpression: aws.String(cond), ExpressionAttributeValues: item{":t": num(t)},
	})
	if err != nil && !isConditionFailed(err) {
		return fmt.Errorf("record layer %s: %w", layer, mapError(err))
	}
	return nil
}

// Layers lists every layer seen on the ruleset, most recently seen first. The per-layer contact count is not kept here
// (the page counts the dots it holds), so Contacts is 0.
func (s *Store) Layers(ctx context.Context, rs domain.Ruleset) ([]domain.LayerInfo, error) {
	rows, err := s.queryAll(ctx, &dynamodb.QueryInput{
		KeyConditionExpression: aws.String("PK = :p"), ExpressionAttributeValues: item{":p": str(layerPK(rs))},
	}, maxLayerRows)
	if err != nil {
		return nil, fmt.Errorf("layers: %w", err)
	}
	out := make([]domain.LayerInfo, 0, len(rows))
	for _, r := range rows {
		out = append(out, domain.LayerInfo{Key: getStr(r, "SK"), Label: fmt.Sprintf("Layer %d", getInt(r, "lyn")),
			FirstSeen: getInt(r, "fs"), LastSeen: getInt(r, "ls")})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].LastSeen != out[j].LastSeen {
			return out[i].LastSeen > out[j].LastSeen
		}
		return out[i].Key < out[j].Key
	})
	return out[:min(len(out), maxLayerRows)], nil
}
