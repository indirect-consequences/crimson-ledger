// Package archtest enforces the import rules from PLAN.md section 3.
package archtest

import (
	"os/exec"
	"slices"
	"sort"
	"strings"
	"testing"
)

// rule: packages matching "from" must not depend on any package in "forbidden".
type rule struct {
	from      string
	forbidden []string
	why       string
}

var rules = []rule{
	{"crimsonledger/api/...", []string{"crimsonledger/internal/ui", "crimsonledger/internal/logparse", "crimsonledger/viewer", "crimsonledger/logger"}, "api must stay headless"},
	{"crimsonledger/internal/domain", []string{"crimsonledger/internal/store", "crimsonledger/internal/apiserver", "crimsonledger/internal/ui"}, "domain is the bottom layer"},
	{"crimsonledger/viewer/...", []string{"crimsonledger/logger", "crimsonledger/api", "crimsonledger/internal/store", "crimsonledger/internal/logparse"}, "viewer talks to the API only (the shell only through its adapter, see adapters)"},
	{"crimsonledger/logger/...", []string{"crimsonledger/viewer", "crimsonledger/api", "crimsonledger/internal/store"}, "logger talks to the API only"},
	{"crimsonledger/internal/ui", []string{"crimsonledger/internal/store", "crimsonledger/internal/apiserver"}, "ui is presentation only"},
}

// TestTestkitIsImportedOnlyFromTests: shipping code must never depend on the test harnesses (T17), including the
// shell's fake modules (shell/shelltest).
func TestTestkitIsImportedOnlyFromTests(t *testing.T) {
	out, err := exec.Command("go", "list", "-deps", "-f", "{{.ImportPath}}", "crimsonledger/api/...", "crimsonledger/viewer/...", "crimsonledger/logger/...",
		"crimsonledger/shell", "crimsonledger/shell/web", "crimsonledger/shell/boot", crimsonMain).CombinedOutput()
	if err != nil {
		t.Skipf("no shipping packages to inspect: %s", out)
	}
	for _, d := range strings.Fields(string(out)) {
		if strings.HasPrefix(d, "crimsonledger/internal/testkit") || strings.HasPrefix(d, "crimsonledger/shell/shelltest") {
			t.Errorf("shipping binary depends on %s", d)
		}
	}
}

func TestImportRules(t *testing.T) {
	for _, r := range rules {
		t.Run(r.from, func(t *testing.T) { // subtest: a skip for one rule must not hide the others
			deps := listDeps(t, r.from)
			for _, bad := range r.forbidden {
				for _, d := range deps {
					if d == bad || strings.HasPrefix(d, bad+"/") {
						t.Errorf("%s imports %s: %s", r.from, d, r.why)
					}
				}
			}
		})
	}
}

func listDeps(t *testing.T, pattern string) []string {
	t.Helper()
	out, err := exec.Command("go", "list", "-deps", "-f", "{{.ImportPath}}", pattern).CombinedOutput()
	if err != nil {
		t.Skipf("pattern %s has no packages yet: %s", pattern, out) // skipped, not passed, until the package exists
	}
	return strings.Fields(string(out))
}

// Merged-app rules (docs/plans/merge-apps.md D4), checked on the whole module's dependency graph:
//
//	for each package p with deps D (go list -deps, tests excluded):
//	  p under shell/ but not shell/cmd/      -> D must not contain viewer/... or logger/...
//	  p outside viewer/ and logger/ with D containing both viewer/... and logger/... -> p must be shell/cmd/crimson
//	(viewer <-> logger and app -> shell are rows of the rules table above.)
const crimsonMain = "crimsonledger/shell/cmd/crimson"

func under(p, root string) bool { return p == root || strings.HasPrefix(p, root+"/") }

func shellViolations(graph map[string][]string) []string {
	var out []string
	for p, deps := range graph {
		if !under(p, "crimsonledger/shell") || under(p, "crimsonledger/shell/cmd") {
			continue
		}
		for _, d := range deps {
			if under(d, "crimsonledger/viewer") || under(d, "crimsonledger/logger") {
				out = append(out, p+" imports "+d+": the shell must stay testable with fake modules")
			}
		}
	}
	return out
}

func bothAppsViolations(graph map[string][]string) []string {
	var out []string
	for p, deps := range graph {
		if p == crimsonMain || under(p, "crimsonledger/viewer") || under(p, "crimsonledger/logger") {
			continue
		}
		var viewer, logger bool
		for _, d := range deps {
			viewer = viewer || under(d, "crimsonledger/viewer")
			logger = logger || under(d, "crimsonledger/logger")
		}
		if viewer && logger {
			out = append(out, p+" imports both apps: only "+crimsonMain+" may")
		}
	}
	return out
}

// Module adapters (merge-apps M3/M4): an app may reach the shell only through its one adapter package, which
// implements shell.Module. Checked per package on the dependency graph:
//
//	for each package p under app with deps D: p not in adapters and D contains shell/... -> violation
//	(so a package that imports the adapter is a violation too: it would pull the shell in.)
var adapters = map[string][]string{
	"crimsonledger/logger": {"crimsonledger/logger/module"},
	"crimsonledger/viewer": {"crimsonledger/viewer/module"},
}

func adapterViolations(graph map[string][]string, app string, allowed []string) []string {
	var out []string
	for p, deps := range graph {
		if !under(p, app) || slices.Contains(allowed, p) {
			continue
		}
		for _, d := range deps {
			if under(d, "crimsonledger/shell") {
				out = append(out, p+" imports "+d+": only "+strings.Join(allowed, ", ")+" may talk to the shell")
				break
			}
		}
	}
	return out
}

func TestAdapterRule_CheckerOnSyntheticGraphs(t *testing.T) {
	g := map[string][]string{
		"crimsonledger/logger/module":       {"crimsonledger/shell", "crimsonledger/logger/internal/app"},
		"crimsonledger/logger/internal/app": {"crimsonledger/internal/ui/window"},
		"crimsonledger/logger/web":          {"crimsonledger/shell/web"},
		"crimsonledger/logger/cmd/x":        {"crimsonledger/logger/module", "crimsonledger/shell"},
		"crimsonledger/loggerx":             {"crimsonledger/shell"},
		"crimsonledger/viewer/web":          {"crimsonledger/shell"},
	}
	got := adapterViolations(g, "crimsonledger/logger", adapters["crimsonledger/logger"])
	sort.Strings(got)
	if len(got) != 2 || !strings.HasPrefix(got[0], "crimsonledger/logger/cmd/x") || !strings.HasPrefix(got[1], "crimsonledger/logger/web") {
		t.Fatalf("logger adapter violations %v", got)
	}
	if got := adapterViolations(g, "crimsonledger/viewer", nil); len(got) != 1 {
		t.Fatalf("viewer adapter violations %v", got)
	}
}

func TestAdapterRule(t *testing.T) {
	graph := depGraph(t, "crimsonledger/...")
	for app, allowed := range adapters {
		for _, v := range adapterViolations(graph, app, allowed) {
			t.Error(v)
		}
	}
}

func TestMergeRules_CheckersOnSyntheticGraphs(t *testing.T) {
	bad := map[string][]string{
		"crimsonledger/shell":           {"crimsonledger/internal/ui/page", "crimsonledger/viewer/internal/app"},
		"crimsonledger/shell/web":       {"crimsonledger/logger/web"},
		"crimsonledger/shell/cmd/other": {"crimsonledger/viewer/web", "crimsonledger/logger/web"},
	}
	if got := shellViolations(bad); len(got) != 2 {
		t.Fatalf("shell violations %v", got)
	}
	if got := bothAppsViolations(bad); len(got) != 1 || !strings.HasPrefix(got[0], "crimsonledger/shell/cmd/other") {
		t.Fatalf("both-apps violations %v", got)
	}
	good := map[string][]string{
		"crimsonledger/shell":           {"crimsonledger/internal/ui/page"},
		crimsonMain:                     {"crimsonledger/shell", "crimsonledger/viewer/internal/app", "crimsonledger/logger/internal/app"},
		"crimsonledger/viewer/cmd/x":    {"crimsonledger/viewer/web"},
		"crimsonledger/shellfish":       {"crimsonledger/viewer/web", "crimsonledger/logger/web"},
		"crimsonledger/shell/shelltest": {"crimsonledger/shell"},
	}
	if got := shellViolations(good); len(got) != 0 {
		t.Fatalf("false shell violations %v", got)
	}
	if got := bothAppsViolations(good); len(got) != 1 || !strings.HasPrefix(got[0], "crimsonledger/shellfish") {
		t.Fatalf("both-apps on good graph %v", got)
	}
}

func TestMergeRules(t *testing.T) {
	graph := depGraph(t, "crimsonledger/...")
	if _, ok := graph["crimsonledger/shell"]; !ok {
		t.Fatal("crimsonledger/shell not found: the rules would check nothing")
	}
	for _, v := range append(shellViolations(graph), bothAppsViolations(graph)...) {
		t.Error(v)
	}
}

// One desktop executable (merge-apps D6, M5):
//
//	for each package p named main: D contains internal/ui/window -> p must be shell/cmd/crimson
//	shell/cmd/crimson must exist, be a main, and depend on the window, the shell and both app adapters
//	internal/ui/launcher (the old exec-a-UI front binary) must not exist any more
func desktopMainViolations(mains map[string][]string) []string {
	var out []string
	for p, deps := range mains {
		if p != crimsonMain && slices.Contains(deps, "crimsonledger/internal/ui/window") {
			out = append(out, p+" opens a window: only "+crimsonMain+" may (one executable)")
		}
	}
	deps, ok := mains[crimsonMain]
	if !ok {
		return append(out, crimsonMain+" is missing or not a main package")
	}
	for _, need := range []string{"crimsonledger/internal/ui/window", "crimsonledger/shell", "crimsonledger/logger/module", "crimsonledger/viewer/module"} {
		if !slices.Contains(deps, need) {
			out = append(out, crimsonMain+" does not use "+need)
		}
	}
	return out
}

func TestOneDesktopExecutable_CheckerOnSyntheticGraphs(t *testing.T) {
	bad := map[string][]string{
		"crimsonledger/viewer/cmd/crimson-ledger-ui": {"crimsonledger/internal/ui/window"},
		"crimsonledger/api/cmd/crimson-api":          {"crimsonledger/internal/apiserver"},
	}
	if got := desktopMainViolations(bad); len(got) != 2 {
		t.Fatalf("violations %v", got)
	}
	good := map[string][]string{
		crimsonMain:                         {"crimsonledger/internal/ui/window", "crimsonledger/shell", "crimsonledger/logger/module", "crimsonledger/viewer/module"},
		"crimsonledger/api/cmd/crimson-api": {"crimsonledger/internal/apiserver"},
	}
	if got := desktopMainViolations(good); len(got) != 0 {
		t.Fatalf("false violations %v", got)
	}
}

func TestOneDesktopExecutable(t *testing.T) {
	out, err := exec.Command("go", "list", "-f", `{{.Name}}|{{.ImportPath}}|{{join .Deps ","}}`, "crimsonledger/...").CombinedOutput()
	if err != nil {
		t.Fatalf("go list: %s", out)
	}
	mains := map[string][]string{}
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		parts := strings.SplitN(strings.TrimSpace(line), "|", 3)
		if len(parts) == 3 && parts[0] == "main" {
			mains[parts[1]] = strings.Split(parts[2], ",")
		}
		if len(parts) == 3 && under(parts[1], "crimsonledger/internal/ui/launcher") {
			t.Errorf("%s still exists: crimson preflights in-process", parts[1])
		}
	}
	for _, v := range desktopMainViolations(mains) {
		t.Error(v)
	}
}

// depGraph maps every package matching pattern to its dependencies (tests excluded).
func depGraph(t *testing.T, pattern string) map[string][]string {
	t.Helper()
	out, err := exec.Command("go", "list", "-f", `{{.ImportPath}}|{{join .Deps ","}}`, pattern).CombinedOutput()
	if err != nil {
		t.Fatalf("go list %s: %s", pattern, out)
	}
	g := map[string][]string{}
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		p, deps, _ := strings.Cut(strings.TrimSpace(line), "|")
		g[p] = strings.Split(deps, ",")
	}
	return g
}
