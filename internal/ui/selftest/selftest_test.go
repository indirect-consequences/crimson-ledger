package selftest

import (
	"bytes"
	"strings"
	"testing"

	"crimsonledger/internal/ui/window"
)

// Self-test of the merged app (docs/plans/merge-apps.md M5), validated on paper before the code:
//
//	Wanted(args): true only for "--selftest"
//	Inject(html, nonce, apps): one nonced script before </body>:
//	    on window load: poll window.__shell.mounted() every 50 ms (bounded) until every id in apps is listed
//	      timeout -> selftestDone(mounted, "not every app mounted")
//	    then call shell.state() and <id>.loadSettings() for every app (through the real bindings)
//	      all resolve -> selftestDone(mounted, "");  any reject -> selftestDone(mounted, "<what> did not answer")
//	Bind(w, out, exit, apps): binds selftestDone(mounted []string, problem string):
//	    problem == "" and every app in mounted -> print "SELFTEST OK", code 0
//	    else -> print "SELFTEST FAILED: <problem or the missing apps>", code 1
//	    then w.Terminate() and exit(code)
//	Watchdog(out, exit): after Timeout prints SELFTEST FAILED and exit(1)

var apps = []string{"scout", "ledger"}

func TestWanted(t *testing.T) {
	if !Wanted([]string{"--selftest"}) || Wanted([]string{"--other"}) || Wanted(nil) {
		t.Fatal("Wanted must be true only for --selftest")
	}
}

func TestInject_PutsNoncedScriptBeforeBodyEnd(t *testing.T) {
	got := Inject("<html><body>x</body></html>", "abc", apps)
	if !strings.Contains(got, `<script nonce="abc">`) || !strings.HasSuffix(got, "</script></body></html>") {
		t.Fatalf("bad page: %s", got)
	}
	for _, want := range []string{DoneBinding, "__shell", "mounted", `"scout"`, `"ledger"`, "loadSettings", "shell.state"} {
		if !strings.Contains(got, want) {
			t.Errorf("script lacks %q", want)
		}
	}
}

func TestInject_WithoutBodyAppends(t *testing.T) {
	if got := Inject("<p>x</p>", "n", apps); !strings.HasPrefix(got, "<p>x</p><script nonce=\"n\">") {
		t.Fatalf("bad page: %s", got)
	}
}

func TestInject_AppIDsCannotBreakOutOfTheScript(t *testing.T) {
	got := Inject("<body></body>", "n", []string{"</script><b>"})
	if strings.Contains(got, "</script><b>") {
		t.Fatalf("raw id in the script: %s", got)
	}
}

func call(t *testing.T, mounted []string, problem string) (string, int, *window.FakeWindow) {
	t.Helper()
	w, out := window.NewFake(), &bytes.Buffer{}
	code := -1
	if err := Bind(w, out, func(c int) { code = c }, apps); err != nil {
		t.Fatal(err)
	}
	if _, err := w.Call(DoneBinding, mounted, problem); err != nil {
		t.Fatal(err)
	}
	return out.String(), code, w
}

func TestBind_ReportsOKAndTerminates(t *testing.T) {
	out, code, w := call(t, []string{"scout", "ledger"}, "")
	if out != "SELFTEST OK\n" || code != 0 || !w.Terminated {
		t.Fatalf("out=%q code=%d terminated=%v", out, code, w.Terminated)
	}
}

func TestBind_FailsWhenAnAppDidNotMount(t *testing.T) {
	out, code, w := call(t, []string{"scout"}, "")
	if !strings.HasPrefix(out, "SELFTEST FAILED") || !strings.Contains(out, "ledger") || code != 1 || !w.Terminated {
		t.Fatalf("out=%q code=%d", out, code)
	}
}

func TestBind_FailsWithThePageProblem(t *testing.T) {
	out, code, _ := call(t, []string{"scout", "ledger"}, "ledger.loadSettings did not answer")
	if out != "SELFTEST FAILED: ledger.loadSettings did not answer\n" || code != 1 {
		t.Fatalf("out=%q code=%d", out, code)
	}
}

func TestBind_ProblemTextIsBoundedAndSingleLine(t *testing.T) {
	out, _, _ := call(t, nil, strings.Repeat("x\n", 500))
	if strings.Count(out, "\n") != 1 || len(out) > 300 {
		t.Fatalf("unbounded report: %q", out)
	}
}
