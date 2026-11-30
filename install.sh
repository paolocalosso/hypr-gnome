#!/usr/bin/env bash
# Installa Menu Switch Animation nella cartella estensioni dell'utente.
set -euo pipefail
UUID="menu-switch-animation@oprtorino.net"
SRC="$(cd "$(dirname "$0")" && pwd)"
DEST="$HOME/.local/share/gnome-shell/extensions/$UUID"

mkdir -p "$DEST/schemas"
cp -f "$SRC"/{extension.js,prefs.js,bezier.js,hyprsync.js,metadata.json} "$DEST/"
cp -f "$SRC"/schemas/*.gschema.xml "$DEST/schemas/"
glib-compile-schemas "$DEST/schemas"
echo "Installata in $DEST"
echo "Wayland: fai logout/login, poi: gnome-extensions enable $UUID"
