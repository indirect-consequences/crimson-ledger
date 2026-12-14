package boot

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"testing"

	"crimsonledger/internal/ui/selftest"
	"crimsonledger/internal/ui/window"
	"crimsonledger/shell"
	"crimsonledger/shell/shelltest"
)

// The injected self-test script on a real shell page (fake modules), run in node with shell/web/domfake.mjs:
//
//	load -> waits for __shell.mounted() to list scout and ledger (ledger mounts after the first frame)
//	     -> calls shell.state, scout.loadSettings, ledger.loadSettings -> selftestDone(["scout","ledger"], "")
//	a rejecting loadSettings -> selftestDone(mounted, "<id>.loadSettings did not answer")
//	only scout on the page   -> selftestDone(["scout"], "not every app mounted") after the bounded wait
type nodeReport struct {
	Reports      [][]any `json:"reports"`
	ScriptErrors int     `json:"scriptErrors"`
}

func runSelftestScript(t *testing.T, mode string, mods ...shell.Module) nodeReport {
	t.Helper()
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not installed")
	}
	s, err := shell.New(window.NewFake(), shell.Options{Store: &memStore{}}, mods...)
	if err != nil {
		t.Fatal(err)
	}
	html, nonce, err := s.Page()
	if err != nil {
		t.Fatal(err)
	}
	html = selftest.Inject(html, nonce, []string{"scout", "ledger"})
	st, _ := s.State()
	dir := t.TempDir()
	stJSON, _ := json.Marshal(st)
	if err := os.WriteFile(filepath.Join(dir, "page.html"), []byte(html), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "state.json"), stJSON, 0o600); err != nil {
		t.Fatal(err)
	}
	out, err := exec.Command("node", filepath.Join("testdata", "selftest.mjs"), filepath.Join(dir, "page.html"), filepath.Join(dir, "state.json"), mode).CombinedOutput()
	if err != nil {
		t.Fatalf("node: %v\n%s", err, out)
	}
	var r nodeReport
	if err := json.Unmarshal(out, &r); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	return r
}

func TestSelftestScript_InNode_ReportsBothAppsMounted(t *testing.T) {
	r := runSelftestScript(t, "ok", shelltest.Scout(), shelltest.Ledger())
	if r.ScriptErrors != 0 || len(r.Reports) != 1 || !reflect.DeepEqual(r.Reports[0], []any{[]any{"scout", "ledger"}, ""}) {
		t.Fatalf("%+v", r)
	}
}

func TestSelftestScript_InNode_ReportsAFailingBinding(t *testing.T) {
	r := runSelftestScript(t, "reject", shelltest.Scout(), shelltest.Ledger())
	if len(r.Reports) != 1 || r.Reports[0][1] != "ledger.loadSettings did not answer" {
		t.Fatalf("%+v", r)
	}
}

func TestSelftestScript_InNode_ReportsAMissingApp(t *testing.T) {
	r := runSelftestScript(t, "ok", shelltest.Scout())
	if len(r.Reports) != 1 || !reflect.DeepEqual(r.Reports[0], []any{[]any{"scout"}, "not every app mounted"}) {
		t.Fatalf("%+v", r)
	}
}
