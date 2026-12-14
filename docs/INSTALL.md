# Install Crimson Ledger

Crimson Ledger is one program, `crimson` (`crimson.exe` on Windows). It opens one window with two apps:

- **Crimson Scout** runs on the PC where you play. It reads your combat log and sends it to the server.
- **Crimson Ledger** is the viewer. It shows what the server knows.

A narrow bar on the left side of the window has one small square tile per app: **Scout** at the top, then
**Ledger**. Click a tile (or press Ctrl+1 / Ctrl+2) to switch. The window opens on Scout the first time and on the
app you used last after that. Both apps keep working while the other one is shown: Scout keeps uploading and
Ledger keeps updating.

Each app needs a **server address** and an **API key**, set in that app's own settings. Scout uses an *ingest* key.
Ledger uses a *view* key. See [Get an API key](#get-an-api-key).

Upgrading from version 1.2 or older: the separate `crimson-scout` and `crimson-ledger` programs and their `lib`
folder are gone. Delete the old folder, unpack the new one and start `crimson`. Your settings are kept.

## 1. Check your download

Every release has a `SHA256SUMS` file. Put it in the same folder as your download and run:

```sh
sha256sum --check --ignore-missing SHA256SUMS
```

On macOS use `shasum -a 256 --check --ignore-missing SHA256SUMS`.
On Windows (PowerShell) run `Get-FileHash <file>` and compare the value with the line in `SHA256SUMS`.
Do not run a file whose checksum does not match.

The download for the app is named `crimson-ledger-<version>-<system>`. The `crimson-api-...` download is the
server, which you only need if you run the server yourself.

## 2. Install, per system

### Linux

The app needs two system libraries:

| Distribution | Install command |
|---|---|
| Debian, Ubuntu | `sudo apt install libwebkit2gtk-4.1-0 libgtk-3-0` |
| Fedora | `sudo dnf install webkit2gtk4.1 gtk3` |
| Arch | `sudo pacman -S webkit2gtk-4.1 gtk3` |
| openSUSE | `sudo zypper install libwebkit2gtk-4_1-0 libgtk-3-0` |

Then unpack and start:

```sh
tar -xzf crimson-ledger-*-linux-amd64.tar.gz
cd crimson-ledger-*-linux-amd64
./crimson
```

If the libraries are missing, Linux refuses to start the app with an error about shared libraries. See
[I get an error about shared libraries](#i-get-an-error-about-shared-libraries-linux).

### Windows

1. Unzip the download.
2. Double-click `crimson.exe`.

Windows 11 and current Windows 10 already have the **WebView2 Runtime**. If yours does not, a message tells you so.
Install the *Evergreen Standalone* runtime from <https://developer.microsoft.com/microsoft-edge/webview2/> and start again.

SmartScreen may say "Windows protected your PC". The app is not signed with a paid certificate.
Check the checksum (step 1), then choose **More info**, then **Run anyway**.

### macOS

macOS 11 or newer. No extra libraries.

```sh
tar -xzf crimson-ledger-*-macos-universal.tar.gz
cd crimson-ledger-*-macos-universal
xattr -dr com.apple.quarantine .
./crimson
```

The `xattr` line is needed because the app is not notarised by Apple (that costs money per year).
Run it only after you checked the checksum.

## I get an error about shared libraries (Linux)

If WebKitGTK or GTK is missing, Linux itself stops the app before it starts and prints an error like this:

```
./crimson: error while loading shared libraries: libwebkit2gtk-4.1.so.0: cannot open shared object file: No such file or directory
```

The library named in the message can differ (for example `libgtk-3.so.0`). Run the command for your distribution
from the table above, then start the app again. The app never falls back to a browser or a local web page.

Version 1.2 and older printed a "missing required libraries" message with exit code 78 instead. That message no
longer exists on Linux. On Windows a message still tells you when the WebView2 Runtime is missing; macOS needs no
extra libraries.

## Quick self-test

To check that the window and both apps work on your machine, run:

```sh
./crimson --selftest
```

It prints `SELFTEST OK` and exits. It does not connect to any server.
On a machine without a screen, run it as `xvfb-run -a ./crimson --selftest`.

## Using Ledger (the viewer)

- **Header:** Map picker, Friendly / Hostile / Neutral toggles, the realm in use and Settings.
- **Search and tracking:** type two or more letters, pick a player to track (up to 8; the oldest is dropped). Each gets a colour, a trail and a chip you can click to focus or remove.
- **Side tabs:** *Nearby* (contacts, hostile first), *Bounty* (kill ranking), *History* (the focused player: fixes recorded, first and last fix, last position, share of fixes per map; click a map to open it) and *Status* (connection state, last update, contacts per group and per map).
- **Settings, Display / Appearance:** realm, orientation, time zone, palettes (colour-blind safe, high contrast, mono), dot shapes and sizes, trail style, map grid and opacity, UI scale. They apply at once and are stored in `viewer.json` (mode 0600).

## Where your settings live

In a folder called `.crimson-ledger` in your home folder (Windows: `C:\Users\<you>\.crimson-ledger`):

| File | Holds |
|---|---|
| `logger.json` | Scout settings: server address, ingest key and upload options |
| `viewer.json` | Ledger settings: server address, view key, display and appearance |
| `shell.json` | which app (Scout or Ledger) was shown last |

`logger.json` and `viewer.json` are the same files as in older versions; nothing is converted.
Each file is readable by you only. In the apps the key shows as asterisks. Press the eye button to see it.
To use another folder, set the environment variable `CRIMSON_LEDGER_HOME`.

## Get an API key

- **You run the server on your own machine:** `crimson-api keys create --scope ingest --label my-pc`
  (use `--scope view` for Ledger). The key is printed once. Copy it now.
- **Someone else runs the server:** ask them for a server address and a key.
- **AWS:** the deploy script prints both keys once. See [OPERATIONS.md](OPERATIONS.md).

Paste the address and key into the settings of each app (Scout and Ledger have their own) and press **Test connection**.

## Uninstall

Delete the folder you unpacked. To remove your settings too, delete `.crimson-ledger` in your home folder.
