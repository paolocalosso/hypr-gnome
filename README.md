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
- Context menus:
  - desktop: New Folder, Paste, Select All, Arrange Icons, Show Desktop in
    Files, Open in Terminal, Change Background, Display Settings, settings;
  - files: Open, Open With, Allow Launching, Cut, Copy, Rename, Move to Trash,
    Delete Permanently, Open in Terminal, Show in Files, Properties;
  - Trash: Empty Trash; drives: Eject/Unmount.
- Cut/Copy/Paste use the same clipboard format as Nautilus, so they work
  between the desktop and the file manager in both directions.
- One grid per monitor, laid over the work area (top bar and docks excluded).

## What it does not do (by design)

- Drag and drop between the desktop and applications. A Shell actor cannot be
  a Wayland drag source or target; that is the reason DING is a separate
  program. Use Cut/Copy/Paste, or the file manager.
- Keyboard navigation and shortcuts on the desktop (nothing on the desktop
  has keyboard focus while a window is focused).

## Install

```
bash install.sh
```

It copies `src/` to `~/.local/share/gnome-shell/extensions/shell-desktop-icons@oprtorino.net`,
compiles the schema and offers to disable Ubuntu's DING (two desktop icon
extensions would draw every icon twice). Log out and back in afterwards.

Back to DING:

```
bash install.sh --uninstall
```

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

## Terminal

"Open in Tabby" is shown when Tabby is installed (`tabby` in `PATH` or
`/opt/Tabby/tabby`) and runs `tabby open <folder>`. Without Tabby the entry is
"Open in Terminal" and uses the first terminal found (xdg-terminal-exec,
Ptyxis, Console, GNOME Terminal, kitty, x-terminal-emulator).

## Translations

Strings live in `po/` (Italian: `po/it.po`). After changing strings in the code:

    python3 tools/i18n.py pot   # refresh po/shell-desktop-icons.pot
    python3 tools/i18n.py mo    # compile po/*.po into src/locale/

`install.sh` recompiles them automatically.
