// Package wowfind locates a World of Warcraft install (docs/plans/go-maps.md). It only reads: it never writes inside
// the game folder. Every file system access goes through FS so the search is testable on any host.
package wowfind

import (
	"os"
	"path/filepath"
	"strings"
)

// Products are the game version folders inside an install.
var Products = []string{"_forever_", "_retail_", "_classic_", "_classic_era_"}

// FS is the part of the file system the search needs.
type FS interface {
	IsDir(path string) bool
	// Glob returns the matches of a pattern (filepath.Glob semantics).
	Glob(pattern string) []string
}

// OS is the real file system.
type OS struct{}

// IsDir reports whether path is an existing directory.
func (OS) IsDir(path string) bool { st, err := os.Stat(path); return err == nil && st.IsDir() }

// Glob wraps filepath.Glob, ignoring a bad pattern.
func (OS) Glob(pattern string) []string { m, _ := filepath.Glob(pattern); return m }

// Candidates lists the default install folders for goos, most likely first. Patterns with * are expanded with fs.
func Candidates(goos, home string, fs FS) []string {
	var out []string
	add := func(p ...string) { out = append(out, p...) }
	switch goos {
	case "windows":
		add(`C:\Program Files (x86)\World of Warcraft`, `C:\Program Files\World of Warcraft`,
			`D:\Games\World of Warcraft`, `D:\World of Warcraft`, `E:\Games\World of Warcraft`)
	case "darwin":
		add("/Applications/World of Warcraft", filepath.Join(home, "Applications", "World of Warcraft"))
	default: // Linux through Wine, Lutris, Bottles, Battle.net wrappers, Steam compat prefixes
		pf := filepath.Join("drive_c", "Program Files (x86)", "World of Warcraft")
		add(filepath.Join(home, "Games", "World of Warcraft"),
			filepath.Join(home, ".wine", pf),
			filepath.Join(home, "Games", "battlenet", pf),
			filepath.Join(home, ".local", "share", "Steam", "steamapps", "compatdata", "*", "pfx", pf))
		for _, pattern := range []string{
			filepath.Join(home, ".var", "app", "com.usebottles.bottles", "data", "bottles", "bottles", "*", pf),
			filepath.Join(home, ".local", "share", "bottles", "bottles", "*", pf),
			filepath.Join(home, "Games", "*", pf),
			filepath.Join(home, ".local", "share", "lutris", "runners", "wine", "*", pf),
		} {
			add(pattern)
		}
	}
	return expand(out, fs)
}

func expand(in []string, fs FS) []string {
	var out []string
	for _, c := range in {
		if strings.ContainsAny(c, "*?[") {
			out = append(out, fs.Glob(c)...)
		} else {
			out = append(out, c)
		}
	}
	return out
}

// Install is a validated WoW folder.
type Install struct {
	Dir      string
	Products []string // game version folders found inside, in Products order
}

// Validate reports whether dir is a WoW install: it has Data/data (the game archive) and at least one game version folder.
func Validate(fs FS, dir string) (Install, bool) {
	if dir == "" || !fs.IsDir(filepath.Join(dir, "Data", "data")) {
		return Install{}, false
	}
	in := Install{Dir: dir}
	for _, p := range Products {
		if fs.IsDir(filepath.Join(dir, p)) {
			in.Products = append(in.Products, p)
		}
	}
	return in, len(in.Products) > 0
}

// Find returns the install at configured if it is valid, else the first valid default location.
func Find(fs FS, goos, home, configured string) (Install, bool) {
	if in, ok := Validate(fs, configured); ok {
		return in, true
	}
	for _, c := range Candidates(goos, home, fs) {
		if in, ok := Validate(fs, c); ok {
			return in, true
		}
	}
	return Install{}, false
}
