#!/bin/bash

PATCH_DIR="/home/paolo/patches"
BUILD_DIR="/home/paolo/gnome-shell-build"
VERSION_FILE="/home/paolo/.gnome-patched-version"
LOG_FILE="/home/paolo/gnome-patch-build.log"
BMS_EXTENSION_DIR="/home/paolo/.local/share/gnome-shell/extensions/blur-my-shell@aunetx"
RWC_EXTENSION_DIR="/home/paolo/.local/share/gnome-shell/extensions/rounded-window-corners@fxgn"

CURRENT_VER=$(dpkg -l gnome-shell | awk '/^ii/{print $3}')
PATCHED_VER=$(cat "$VERSION_FILE" 2>/dev/null || echo "")

if [ "$CURRENT_VER" = "$PATCHED_VER" ]; then
    exit 0
fi

echo "[$(date)] gnome-shell aggiornato: $PATCHED_VER → $CURRENT_VER, avvio rebuild..." >> "$LOG_FILE"

# Notifica desktop se c'è una sessione attiva
if [ -n "$DBUS_SESSION_BUS_ADDRESS" ]; then
    notify-send "GNOME Shell aggiornato" "Avvio rebuild patchata per $CURRENT_VER..." --icon=system-software-update
fi

# Rebuild gnome-shell
sudo apt build-dep gnome-shell -y >> "$LOG_FILE" 2>&1

mkdir -p "$BUILD_DIR"
cd "$BUILD_DIR"
rm -rf gnome-shell-*/

apt source "gnome-shell=$CURRENT_VER" >> "$LOG_FILE" 2>&1

SOURCE_DIR=$(ls -d gnome-shell-*/ | head -1)
cd "$SOURCE_DIR"
PATCHED_VER="${CURRENT_VER}+patched1"
ESCAPED_VER=$(echo "$CURRENT_VER" | sed 's/\./\\./g')
sed -i "1s/(${ESCAPED_VER})/(${PATCHED_VER})/" debian/changelog

if ! patch -p1 < "$PATCH_DIR/GnomeShell_BlurEffect__rounded_corners_mask.patch" >> "$LOG_FILE" 2>&1; then
    echo "[$(date)] ERRORE: patch GnomeShell fallita!" >> "$LOG_FILE"
    [ -n "$DBUS_SESSION_BUS_ADDRESS" ] && notify-send "GNOME Patch FALLITA" "Controlla $LOG_FILE" --icon=dialog-error --urgency=critical
    exit 1
fi

DEB_BUILD_OPTIONS=nocheck dpkg-buildpackage -b -uc -us -j"$(nproc)" >> "$LOG_FILE" 2>&1

cd "$BUILD_DIR"
sudo dpkg -i gnome-shell_*.deb gnome-shell-common_*.deb >> "$LOG_FILE" 2>&1

echo "$PATCHED_VER" > "$VERSION_FILE"
echo "[$(date)] Build completata per $CURRENT_VER" >> "$LOG_FILE"

# BMS è già pre-patchata nella release dbrun3, nessuna patch manuale necessaria
echo "[$(date)] BMS: pre-patchata, ricompilo solo gli schemi..." >> "$LOG_FILE"
glib-compile-schemas "/home/paolo/.local/share/gnome-shell/extensions/blur-my-shell@aunetx/schemas/" >> "$LOG_FILE" 2>&1 || true

# RWC: scarica versione patchata dal repo dbrun3
TMP_RWC=$(mktemp -d)
wget -q -O "$TMP_RWC/rwc.tar.gz" \
    "https://github.com/dbrun3/blur-my-rounded-window-corners/releases/latest/download/rounded-window-corners.tar.gz" && \
    mkdir -p "$RWC_EXTENSION_DIR" && \
    tar -xzf "$TMP_RWC/rwc.tar.gz" -C "$RWC_EXTENSION_DIR" --strip-components=1 >> "$LOG_FILE" 2>&1 || true
rm -rf "$TMP_RWC"

if [ -n "$DBUS_SESSION_BUS_ADDRESS" ]; then
    notify-send "GNOME Patch completata" "Versione $CURRENT_VER installata. Fai logout/login." \
        --icon=emblem-default --urgency=normal
fi
