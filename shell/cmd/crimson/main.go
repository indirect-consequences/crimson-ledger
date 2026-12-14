// Command crimson is the desktop app: one window with Crimson Scout and Crimson Ledger side by side behind a
// vertical app bar (docs/plans/merge-apps.md). It is the only desktop executable and the only package that wires
// both apps; everything else is in shell/boot. Build the real window with -tags webview (cgo on Linux and macOS);
// without the tag it compiles but exits 70.
package main

import (
	"os"

	scout "crimsonledger/logger/module"
	"crimsonledger/shell"
	"crimsonledger/shell/boot"
	ledger "crimsonledger/viewer/module"
)

// version is stamped at build time with -ldflags "-X main.version=...".
var version = "dev"

func main() { os.Exit(boot.Run(os.Args[1:], boot.Production(version, modules))) }

// modules is the production app list: tiles top to bottom, Scout (the default app) first.
func modules() ([]shell.Module, error) { return wire(ledger.New) }

func wire(newLedger func() (*ledger.Ledger, error)) ([]shell.Module, error) {
	l, err := newLedger()
	if err != nil {
		return nil, err
	}
	return []shell.Module{scout.New(), l}, nil
}
