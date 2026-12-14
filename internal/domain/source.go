package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"unicode"

)

// SanitizeSource turns free text into a valid source label: accents folded, every run of characters outside
// [A-Za-z0-9_.-] becomes one "_", leading and trailing "_", "." and "-" are trimmed, at most MaxSourceLen runes.
// It returns "" when nothing usable is left.
func SanitizeSource(s string) string {
	var b strings.Builder
	lastUnderscore := false
	for _, r := range s {
		if unicode.Is(unicode.Mn, r) {
			continue
		}
		if to, ok := foldRunes[unicode.ToLower(r)]; ok {
			if unicode.IsUpper(r) {
				to = unicode.ToUpper(to)
			}
			r = to
		}
		if r < 0x80 && (r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '.' || r == '-') {
			b.WriteRune(r)
			lastUnderscore = false
		} else if !lastUnderscore {
			b.WriteByte('_')
			lastUnderscore = true
		}
	}
	out := strings.Trim(b.String(), "_.-")
	if r := []rune(out); len(r) > MaxSourceLen {
		out = strings.Trim(string(r[:MaxSourceLen]), "_.-")
	}
	return out
}

// FallbackSource is the label used until the log owner is known: "scout-" and six hex characters of seed's hash.
// The seed is something stable and non-secret (the API key id), so the label survives restarts.
func FallbackSource(seed string) string {
	sum := sha256.Sum256([]byte(seed))
	return "scout-" + hex.EncodeToString(sum[:3])
}

// DeriveSource builds the upload source from the log owner's raw name ("Ann-Realm-PvP-US") and the detected realm
// suffix ("-Realm-PvP-US"): "Ann-Realm", or just "Ann" while the realm is unknown. With no owner it is FallbackSource(seed).
func DeriveSource(ownerRaw, realmSuffix, seed string) string {
	if ownerRaw != "" {
		name := strings.TrimSuffix(ownerRaw, realmSuffix)
		name, _, _ = strings.Cut(name, "-")
		label := name
		if realm, _, _ := strings.Cut(strings.TrimPrefix(realmSuffix, "-"), "-"); realm != "" && realmSuffix != "" && strings.HasSuffix(ownerRaw, realmSuffix) {
			label = name + "-" + realm
		}
		if s := SanitizeSource(label); s != "" {
			return s
		}
	}
	return FallbackSource(seed)
}
