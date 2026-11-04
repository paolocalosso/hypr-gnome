# Shell Desktop Icons

Desktop icons for GNOME Shell 49–51, drawn by the Shell itself.

Desktop Icons NG (DING) is a separate GTK program that opens a transparent
full-screen window, and every menu is another window. Extensions that work on
windows — Rounded Window Corners, Blur my Shell — treat it as an ordinary
window, and each new GTK or Mutter release can break its popups (on
Ubuntu 26.10 / GNOME 51 its right-click menu came out the wrong size).

Here the icons are Clutter actors in the Shell's background group, between
the wallpaper and the windows. There is no window to exclude anywhere, and the
menus are the same popup menus as the top bar's.

| Desktop menu | File menu | Drive menu |
|---|---|---|
| ![Desktop context menu](screenshots/1.png) | ![File context menu](screenshots/2.png) | ![Drive context menu](screenshots/3.png) |

## What it does

- Files and folders of `~/Desktop` (XDG desktop folder), kept up to date with
  a file monitor; Home, Trash (empty/full icon) and mounted drives, each
  optional.
- Thumbnails from the shared cache (`~/.cache/thumbnails`), generated in the
  background through GnomeDesktop when missing.
- Double click opens; `.desktop` launchers start once allowed
  (“Allow Launching”, the same `metadata::trusted` flag Nautilus and DING use).
- Click, Ctrl+click and rubber-band selection.
- Drag icons to move them (also across monitors); drop onto a folder or Home
  to move files there, onto a drive to copy, onto the Trash to trash them.
  Positions are saved in the files' GIO metadata, so they survive renames.
- Lock Icon Positions (desktop menu or settings): icons stay where they are;
  dropping onto a folder, drive or the Trash still works.
- Context menus:
  - desktop: New Folder, Paste, Select All, Arrange Icons, Lock/Unlock Icon
    Positions, Show Desktop in
    Files, Open in Tabby / Open in Terminal, Change Background, Display
    Settings, settings;
  - files: Open, Open With, Allow Launching, Cut, Copy, Rename, Move to Trash,
    Delete Permanently, Open in Tabby / Open in Terminal, Show in Files,
    Properties;
  - Trash: Empty Trash; drives: Eject/Unmount.
- Cut/Copy/Paste use the same clipboard format as Nautilus, so they work
  between the desktop and the file manager in both directions.
- One grid per monitor, laid over the work area (top bar and docks excluded).
- Translated into Italian; more languages welcome (see Translations).

## What it does not do (by design)

- Drag and drop between the desktop and applications. A Shell actor cannot be
  a Wayland drag source or target; that is the reason DING is a separate
  program. Use Cut/Copy/Paste, or the file manager.
- Keyboard navigation and shortcuts on the desktop (nothing on the desktop
  has keyboard focus while a window is focused).

## Requirements

- GNOME Shell 49, 50 or 51.
- Optional, for thumbnails: the GnomeDesktop 4.0 typelib
  (`gir1.2-gnomedesktop-4.0` on Debian/Ubuntu, `gnome-desktop4` on Fedora).
  Without it the icons still work, with generic file icons.
- Do not run it together with another desktop icons extension (DING,
  Desktop Icons NG, Gtk4 Desktop Icons NG): both would draw every icon.

## Install

From [extensions.gnome.org](https://extensions.gnome.org) — search for
“Shell Desktop Icons” — or from source:

```
git clone https://github.com/paolocalosso/shell-desktop-icons.git
cd shell-desktop-icons
bash install.sh
```

`install.sh` copies `src/` to `~/.local/share/gnome-shell/extensions/shell-desktop-icons@oprtorino.net`,
compiles the schema and translations, and offers to disable Ubuntu's DING.
Log out and back in afterwards (GNOME Shell on Wayland cannot reload an
extension's code in a running session).

Uninstall and go back to DING:

```
bash install.sh --uninstall
```

## Build the extensions.gnome.org package

```
python3 tools/pack.py
```

writes `dist/shell-desktop-icons@oprtorino.net.shell-extension.zip`, ready to
upload or to install with `gnome-extensions install --force <zip>`.

## Layout

| File | |
|---|---|
| `src/extension.js` | enable/disable, waits for Shell start-up |
| `src/desktopManager.js` | items, placement, selection, dragging, menus, actions |
| `src/desktopGrid.js` | one monitor's cell grid |
| `src/desktopItem.js` | one icon (file, Home, Trash, drive) |
| `src/fileOps.js` | open, trash, delete, rename, clipboard, terminal, FileManager1 D-Bus |
| `src/dialogs.js` | name and confirmation dialogs |
| `src/thumbnails.js` | thumbnail cache lookup and generation |
| `src/prefs.js` | preferences window |
| `po/` | translations |
| `tools/i18n.py` | string extraction and `.mo` compilation (no gettext needed) |
| `tools/pack.py` | builds the extensions.gnome.org zip |

## Terminal

"Open in Tabby" is shown when Tabby is installed (`tabby` in `PATH` or
`/opt/Tabby/tabby`) and runs `tabby open <folder>`. Without Tabby the entry is
"Open in Terminal" and uses the first terminal found (xdg-terminal-exec,
Ptyxis, Console, GNOME Terminal, kitty, x-terminal-emulator).

## File manager

“Show Desktop in …” and “Show in …” use the default app for folders
(`xdg-mime query default inode/directory`) and show its name.

They go through the `org.freedesktop.FileManager1` D-Bus interface (which
selects the file and raises the window) only when the process owning that
name is the default file manager — Nautilus often keeps the name while
running in the background, even when it is not the default. Otherwise the
folder is opened with the default app. “Properties” always uses
FileManager1.

Known to implement FileManager1: Nautilus, Nemo, Thunar, Caja, Dolphin,
[Millnautilus](https://github.com/paolocalosso/millnautilus).

## Translations

Strings live in `po/`. To add a language, copy `po/shell-desktop-icons.pot`
to `po/<lang>.po` (e.g. `po/de.po`), fill in the `msgstr` lines (any PO
editor works, e.g. Poedit or GNOME Translation Editor) and open a pull
request. After changing strings in the code:

    python3 tools/i18n.py pot   # refresh po/shell-desktop-icons.pot
    python3 tools/i18n.py mo    # compile po/*.po into src/locale/

`install.sh` recompiles them automatically.

## License

GPL-2.0-or-later, see [LICENSE](LICENSE). © 2026 Paolo Calosso,
[OPR Torino](https://oprtorino.net).
