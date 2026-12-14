package wowfind

import (
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"
)

type fakeFS struct{ dirs map[string]bool }

func newFS(dirs ...string) *fakeFS {
	f := &fakeFS{dirs: map[string]bool{}}
	for _, d := range dirs {
		f.dirs[filepath.Clean(d)] = true
	}
	return f
}
func (f *fakeFS) IsDir(p string) bool { return f.dirs[filepath.Clean(p)] }
func (f *fakeFS) Glob(pattern string) []string {
	var out []string
	for d := range f.dirs {
		if ok, _ := filepath.Match(filepath.Clean(pattern), d); ok {
			out = append(out, d)
		}
	}
	sort.Strings(out)
	return out
}

func install(root string, products ...string) []string {
	out := []string{root, filepath.Join(root, "Data"), filepath.Join(root, "Data", "data")}
	for _, p := range products {
		out = append(out, filepath.Join(root, p))
	}
	return out
}

func TestValidate(t *testing.T) {
	root := filepath.Join("g", "WoW")
	tests := []struct {
		name string
		dirs []string
		want []string
		ok   bool
	}{
		{"retail and forever", install(root, "_retail_", "_forever_"), []string{"_forever_", "_retail_"}, true},
		{"no product folder", install(root), nil, false},
		{"no archive", []string{root, filepath.Join(root, "_retail_")}, nil, false},
		{"missing", nil, nil, false},
	}
	for _, tc := range tests {
		got, ok := Validate(newFS(tc.dirs...), root)
		if ok != tc.ok || !reflect.DeepEqual(got.Products, tc.want) {
			t.Errorf("%s: %+v %v", tc.name, got, ok)
		}
	}
	if _, ok := Validate(newFS(), ""); ok {
		t.Error("empty path must not validate")
	}
}

func TestCandidates_PerOS(t *testing.T) {
	win := Candidates("windows", `C:\Users\u`, newFS())
	if len(win) == 0 || win[0] != `C:\Program Files (x86)\World of Warcraft` {
		t.Errorf("windows: %v", win)
	}
	if mac := Candidates("darwin", "/Users/u", newFS()); mac[0] != "/Applications/World of Warcraft" {
		t.Errorf("darwin: %v", mac)
	}
	home := filepath.Join("h", "u")
	pf := filepath.Join("drive_c", "Program Files (x86)", "World of Warcraft")
	bottle := filepath.Join(home, ".var", "app", "com.usebottles.bottles", "data", "bottles", "bottles", "Gaming", pf)
	steam := filepath.Join(home, ".local", "share", "Steam", "steamapps", "compatdata", "12345", "pfx", pf)
	lin := Candidates("linux", home, newFS(bottle, steam))
	for _, want := range []string{filepath.Join(home, "Games", "World of Warcraft"), filepath.Join(home, ".wine", pf), bottle, steam} {
		found := false
		for _, c := range lin {
			found = found || filepath.Clean(c) == filepath.Clean(want)
		}
		if !found {
			t.Errorf("linux candidates miss %s: %v", want, lin)
		}
	}
	for _, c := range lin {
		if strings.Contains(c, "*") {
			t.Errorf("unexpanded pattern %q", c)
		}
	}
}

func TestFind_ConfiguredWinsThenDefaults(t *testing.T) {
	home := filepath.Join("h", "u")
	wine := filepath.Join(home, ".wine", "drive_c", "Program Files (x86)", "World of Warcraft")
	custom := filepath.Join("mnt", "games", "wow")
	fs := newFS(append(install(wine, "_retail_"), install(custom, "_forever_")...)...)
	if in, ok := Find(fs, "linux", home, custom); !ok || in.Dir != custom {
		t.Errorf("configured: %+v %v", in, ok)
	}
	if in, ok := Find(fs, "linux", home, ""); !ok || in.Dir != wine {
		t.Errorf("default: %+v %v", in, ok)
	}
	if in, ok := Find(fs, "linux", home, filepath.Join("bad")); !ok || in.Dir != wine {
		t.Errorf("a bad configured folder falls back to the defaults: %+v %v", in, ok)
	}
	if _, ok := Find(newFS(), "linux", home, ""); ok {
		t.Error("nothing installed must not be found")
	}
}
