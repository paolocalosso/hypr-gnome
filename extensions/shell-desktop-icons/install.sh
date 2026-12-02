#!/bin/bash
# Install Shell Desktop Icons for the current user.
#
#   bash install.sh             install (or update) and compile the schema
#   bash install.sh --uninstall remove it and re-enable Ubuntu's DING
#
# GNOME Shell caches extension modules: after installing or updating, log
# out and back in (Wayland) for the new code to load.

set -euo pipefail

UUID="shell-desktop-icons@oprtorino.net"
SRC="$(cd "$(dirname "$0")" && pwd)/src"
DEST="$HOME/.local/share/gnome-shell/extensions/$UUID"
DING="ding@rastersoft.com"

if [[ "${1:-}" == "--uninstall" ]]; then
    gnome-extensions disable "$UUID" 2>/dev/null || true
    rm -rf "$DEST"
    gnome-extensions enable "$DING" 2>/dev/null || true
    echo "Removed $UUID; $DING re-enabled. Log out and back in."
    exit 0
fi

[[ -r "$SRC/metadata.json" ]] || { echo "missing $SRC/metadata.json" >&2; exit 1; }

# Rebuild translations from po/ (the compiled .mo files are also shipped in src/locale).
command -v python3 >/dev/null && python3 "$(dirname "$SRC")/tools/i18n.py" mo >/dev/null || true

mkdir -p "$DEST"
rsync -a --delete --exclude 'schemas/gschemas.compiled' "$SRC/" "$DEST/" 2>/dev/null ||
    { rm -rf "$DEST"; cp -a "$SRC" "$DEST"; }
glib-compile-schemas "$DEST/schemas"
echo "Installed to $DEST"

# Two desktop icon extensions at once draw every icon twice.
if gnome-extensions info "$DING" 2>/dev/null | grep -qi 'state: *\(active\|enabled\)'; then
    read -rp "Disable Ubuntu's Desktop Icons NG ($DING)? [Y/n] " answer
    if [[ ! "$answer" =~ ^[nN]$ ]]; then
        gnome-extensions disable "$DING"
        echo "$DING disabled (re-enable with: gnome-extensions enable $DING)"
    fi
fi

gnome-extensions enable "$UUID" 2>/dev/null ||
    echo "Log out and back in, then: gnome-extensions enable $UUID"
echo "Done. If the extension was already running, log out and back in to load the new code."
