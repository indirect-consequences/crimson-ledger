package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// shell.json (docs/plans/merge-apps.md D5):
//   load: missing file -> defaults {version 1, last_app "scout"} written at 0600
//   strict: unknown fields, trailing data, wrong version, malformed id -> error
//   last_app is only checked for shape here; the shell maps an unknown (but well-formed) id to "scout".

func TestShellDefaults(t *testing.T) {
	d := ShellDefaults()
	if d.Version != 1 || d.LastApp != "scout" {
		t.Fatalf("defaults = %+v", d)
	}
	if err := d.Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestShell_RoundTrip(t *testing.T) {
	home := newHome(t)
	got, err := Load(ShellFile, ShellDefaults)
	if err != nil || got != ShellDefaults() {
		t.Fatalf("first load = %+v, %v", got, err)
	}
	if _, err := os.Stat(filepath.Join(home, ShellFile)); err != nil {
		t.Fatalf("defaults not written: %v", err)
	}
	got.LastApp = "ledger"
	if err := Save(ShellFile, got); err != nil {
		t.Fatal(err)
	}
	again, err := Load(ShellFile, ShellDefaults)
	if err != nil || again.LastApp != "ledger" || again.Version != 1 {
		t.Fatalf("reload = %+v, %v", again, err)
	}
}

func TestShell_StrictDecode(t *testing.T) {
	home := newHome(t)
	path := filepath.Join(home, ShellFile)
	for name, body := range map[string]string{
		"unknown field": `{"version":1,"last_app":"scout","show_bar":false}`,
		"trailing data": `{"version":1,"last_app":"scout"} {}`,
		"wrong version": `{"version":2,"last_app":"scout"}`,
		"bad id":        `{"version":1,"last_app":"../x"}`,
		"upper id":      `{"version":1,"last_app":"Scout"}`,
		"not json":      `last_app=scout`,
	} {
		writeFile(t, path, body, 0o600)
		if _, err := Load(ShellFile, ShellDefaults); err == nil {
			t.Errorf("%s: accepted %s", name, body)
		}
	}
}

func TestShell_ValidateEmptyAndWellFormedIDs(t *testing.T) {
	for _, id := range []string{"", "scout", "ledger", "app2"} {
		if err := (ShellConfig{Version: 1, LastApp: id}).Validate(); err != nil {
			t.Errorf("%q rejected: %v", id, err)
		}
	}
	err := (ShellConfig{Version: 1, LastApp: strings.Repeat("a", 17)}).Validate()
	if err == nil || !strings.Contains(err.Error(), "shell.json") {
		t.Fatalf("long id: %v", err)
	}
}

func TestShell_SaveRefusesInvalid(t *testing.T) {
	newHome(t)
	if err := Save(ShellFile, ShellConfig{Version: 1, LastApp: "a b"}); err == nil {
		t.Fatal("saved an invalid last_app")
	}
}
