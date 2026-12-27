#!/usr/bin/env bash
# Installa Hypr Paper nella cartella estensioni dell'utente
set -euo pipefail
UUID="hypr-paper@oprtorino.net"
SRC="$(cd "$(dirname "$0")" && pwd)"
DEST="$HOME/.local/share/gnome-shell/extensions/$UUID"

mkdir -p "$DEST"
cp -r "$SRC"/{metadata.json,extension.js,helper.js,motion.js,catalog.js,layouts.js,shaders.js,prefs.js,stylesheet.css,schemas} "$DEST"/
glib-compile-schemas "$DEST/schemas"
mkdir -p "$HOME/Pictures/Wallpapers"

echo "Installata in $DEST"
echo "Su Wayland: logout/login, poi:  gnome-extensions enable $UUID"
