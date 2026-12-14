package config

import (
	"fmt"
	"regexp"
)

// ShellFile is the merged app's own config file (docs/plans/merge-apps.md D5). viewer.json and logger.json stay as they are.
const ShellFile = "shell.json"

// appIDPattern is the shape of a module id ("scout", "ledger"); the shell itself checks the id is registered.
var appIDPattern = regexp.MustCompile(`^[a-z][a-z0-9]{0,15}$`)

// ShellConfig is shell.json. There is deliberately no app-bar on/off field: the bar is always visible.
type ShellConfig struct {
	Version int    `json:"version"`
	LastApp string `json:"last_app"`
}

// ShellDefaults returns the shell.json written on first run: Scout selected.
func ShellDefaults() ShellConfig {
	return ShellConfig{Version: configVersion, LastApp: "scout"}
}

// Validate checks the version and the shape of last_app (empty means "default app").
func (c ShellConfig) Validate() error {
	if err := validateVersion(ShellFile, c.Version); err != nil {
		return err
	}
	if c.LastApp != "" && !appIDPattern.MatchString(c.LastApp) {
		return fmt.Errorf("%s: last_app must be a lowercase app id of at most 16 letters or digits", ShellFile)
	}
	return nil
}
