package domain

import (
	"strings"
	"testing"
)

func TestSanitizeSource(t *testing.T) {
	tests := []struct{ in, want string }{
		{"Ánn Marie", "Ann_Marie"}, {"..", ""}, {"日本語", ""}, {"O'Neil!!", "O_Neil"}, {"a.B_c-1", "a.B_c-1"},
		{"  spaced  out ", "spaced_out"}, {strings.Repeat("x", 40), strings.Repeat("x", 32)}, {"", ""},
	}
	for _, tc := range tests {
		if got := SanitizeSource(tc.in); got != tc.want {
			t.Errorf("SanitizeSource(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestDeriveSource(t *testing.T) {
	tests := []struct{ name, owner, realm, seed, want string }{
		{"owner and realm", "Ann-Realm-PvP-US", "-Realm-PvP-US", "k3f9a2x1", "Ann-Realm"},
		{"realm unknown", "Ann-Realm-PvP-US", "", "k3f9a2x1", "Ann"},
		{"no owner", "", "-Realm-PvP-US", "k3f9a2x1", FallbackSource("k3f9a2x1")},
		{"unusable owner", "日本語-X", "", "seed", FallbackSource("seed")},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := DeriveSource(tc.owner, tc.realm, tc.seed)
			if got != tc.want {
				t.Errorf("got %q want %q", got, tc.want)
			}
			if got != "" && !sourceRE.MatchString(got) {
				t.Errorf("%q is not a valid source", got)
			}
		})
	}
	if f := FallbackSource("a"); f != FallbackSource("a") || f == FallbackSource("b") || len(f) != 12 {
		t.Errorf("fallback %q is not stable, distinct and 12 chars", f)
	}
}
