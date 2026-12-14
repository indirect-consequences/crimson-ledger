#!/usr/bin/env bash
# Runs the library-install commands from docs/INSTALL.md in clean distro containers, then the packaged app's
# --selftest under xvfb. Proves the install table is right per distro. Needs docker and a built dist/linux-amd64.
# Usage: scripts/doc-test.sh [ubuntu|fedora|arch ...]   (default: all three)
#
# Since 1.3.0 `crimson` is one cgo binary linked against WebKitGTK, so on a machine without the libraries the
# system loader refuses it before main runs (glibc: "error while loading shared libraries: libwebkit2gtk-4.1.so.0",
# exit 127). That loader error is the accepted behaviour (docs/plans/merge-apps.md, section 7); the old launcher's
# friendly "missing required libraries" message and exit 78 no longer exist on Linux. This test asserts the loader
# error before the install and SELFTEST OK after it.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -x dist/linux-amd64/crimson ] || { echo "run 'make dist' first (needs dist/linux-amd64/crimson)" >&2; exit 1; }

# distro | image | doc-row prefix | extra packages the headless test itself needs (not from the docs)
run() {
  local name="$1" image="$2" row="$3" extra="$4" prep="$5"
  local cmd; cmd="$(grep -F "| $row |" docs/INSTALL.md | sed -E 's/.*`(sudo [^`]+)`.*/\1/; s/^sudo //')"
  [ -n "$cmd" ] || { echo "$name: no install command in INSTALL.md" >&2; return 1; }
  echo "== $name: $cmd"
  docker run --rm -v "$PWD/dist/linux-amd64:/app:ro" "$image" sh -c "
    $prep
    out=\$(/app/crimson --selftest 2>&1); code=\$?
    [ \$code -ne 0 ] || { echo 'expected a loader failure without libraries, got exit 0'; exit 1; }
    echo \"\$out\" | grep -q 'error while loading shared libraries' || { echo 'loader error not shown:'; echo \"\$out\"; exit 1; }
    echo \"\$out\" | grep -Eq 'lib(webkit2gtk|javascriptcoregtk|gtk-3|gdk-3|soup)' || { echo 'loader error names no WebKitGTK/GTK library:'; echo \"\$out\"; exit 1; }
    yes | $cmd >/dev/null   # the doc commands are interactive (no -y / --noconfirm)
    $extra
    xvfb-run -a /app/crimson --selftest | grep -qx 'SELFTEST OK'"
}
want=("$@"); [ ${#want[@]} -gt 0 ] || want=(ubuntu fedora arch)
for d in "${want[@]}"; do
  case "$d" in
    ubuntu) run ubuntu ubuntu:24.04 'Debian, Ubuntu' 'apt-get install -y xvfb >/dev/null' 'apt-get update >/dev/null' ;;
    fedora) run fedora fedora:latest 'Fedora' 'dnf install -y xorg-x11-server-Xvfb >/dev/null' ':' ;;
    arch)   run arch archlinux:latest 'Arch' 'pacman -S --noconfirm xorg-server-xvfb >/dev/null' 'pacman -Sy --noconfirm >/dev/null' ;;
    *) echo "unknown distro $d" >&2; exit 2 ;;
  esac
done
echo "doc-test OK"
