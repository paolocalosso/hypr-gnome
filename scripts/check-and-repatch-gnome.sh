#!/bin/bash
# check-and-repatch-gnome.sh — rileva aggiornamenti di gnome-shell e ricostruisce
# la versione patchata (corner-radius su ShellBlurEffect).
#
# Modalità:
#   (nessun arg)        check veloce, chiamato dall'hook apt come root.
#                       Se serve una rebuild, la schedula come unità systemd
#                       transient staccata: non blocca apt e parte quando i
#                       lock apt/dpkg sono liberi.
#   --rebuild           esegue la rebuild vera e propria (root).
#   --rebuild --force   ritenta anche se la stessa versione è già fallita.
#
# Stato in /var/lib/gnome-blur-patch/:
#   version   ultima versione patchata installata con successo
#   failed    versione upstream la cui build è fallita (evita retry a ogni apt)

set -u

PATCH_USER="paolo"
USER_HOME="/home/$PATCH_USER"
PATCH_DIR="$USER_HOME/patches"
BUILD_DIR="$USER_HOME/gnome-shell-build"
LOG_FILE="$USER_HOME/gnome-patch-build.log"
STATE_DIR="/var/lib/gnome-blur-patch"
VERSION_FILE="$STATE_DIR/version"
FAIL_FILE="$STATE_DIR/failed"
LOCK_FILE="/run/gnome-blur-repatch.lock"
SCRIPT_PATH="$(readlink -f "$0")"

log() { echo "[$(date)] $*" >> "$LOG_FILE"; }

# Notifica desktop all'utente (lo script gira come root: serve il suo bus di sessione)
notify_user() {
    local title="$1" body="$2" urgency="${3:-normal}" icon="${4:-system-software-update}"
    local uid bus
    uid=$(id -u "$PATCH_USER" 2>/dev/null) || return 0
    bus="/run/user/$uid/bus"
    [ -S "$bus" ] || return 0
    runuser -u "$PATCH_USER" -- env DBUS_SESSION_BUS_ADDRESS="unix:path=$bus" \
        notify-send "$title" "$body" --icon="$icon" --urgency="$urgency" 2>/dev/null || true
}

if [ "$(id -u)" -ne 0 ]; then
    echo "Eseguire come root: sudo $0 ${*:-}" >&2
    exit 1
fi

mkdir -p "$STATE_DIR"
# Migrazione dal vecchio file di stato in $HOME
if [ ! -s "$VERSION_FILE" ] && [ -s "$USER_HOME/.gnome-patched-version" ]; then
    cp "$USER_HOME/.gnome-patched-version" "$VERSION_FILE"
fi

CURRENT_VER=$(dpkg-query -W -f='${Version}' gnome-shell 2>/dev/null || true)
[ -n "$CURRENT_VER" ] || exit 0
UPSTREAM_VER="${CURRENT_VER%+patched*}"
RECORDED_VER=$(cat "$VERSION_FILE" 2>/dev/null || echo "")
FAILED_VER=$(cat "$FAIL_FILE" 2>/dev/null || echo "")

# ══ Modalità check (hook apt) ═════════════════════════════════════════════════
if [ "${1:-}" != "--rebuild" ]; then
    # Caso comune: tutto allineato, uscita immediata senza toccare nulla
    [ "$CURRENT_VER" = "$RECORDED_VER" ] && exit 0

    # gnome-shell installato è già patchato, solo il record è disallineato: sync
    if [ "$CURRENT_VER" != "$UPSTREAM_VER" ]; then
        log "gnome-shell già patchato ($CURRENT_VER), sincronizzo il version file."
        echo "$CURRENT_VER" > "$VERSION_FILE"
        exit 0
    fi

    # Questa versione ha già fallito la build: non ritentare a ogni apt
    [ "$FAILED_VER" = "$UPSTREAM_VER" ] && exit 0

    log "gnome-shell aggiornato a $CURRENT_VER (record: ${RECORDED_VER:-nessuno}), schedulo rebuild in background."
    notify_user "GNOME Shell aggiornato" "Rebuild patchata per $CURRENT_VER schedulata in background."
    # Unità transient: parte dopo la fine della transazione apt, a lock liberi.
    # Se una rebuild è già schedulata/in corso, systemd-run fallisce: va bene così.
    systemd-run --unit=gnome-blur-repatch --on-active=30 \
        --property=Nice=10 --property=IOSchedulingClass=idle \
        "$SCRIPT_PATH" --rebuild >> "$LOG_FILE" 2>&1 || true
    exit 0
fi

# ══ Modalità --rebuild ════════════════════════════════════════════════════════
FORCE=0
[ "${2:-}" = "--force" ] && FORCE=1

exec 9>"$LOCK_FILE"
flock -n 9 || { log "Rebuild già in corso, esco."; exit 0; }

if [ "$FORCE" -eq 0 ]; then
    [ "$CURRENT_VER" = "$RECORDED_VER" ] && exit 0
    if [ "$CURRENT_VER" != "$UPSTREAM_VER" ]; then
        echo "$CURRENT_VER" > "$VERSION_FILE"
        exit 0
    fi
    if [ "$FAILED_VER" = "$UPSTREAM_VER" ]; then
        log "Build per $UPSTREAM_VER già fallita. Ritenta con: sudo $SCRIPT_PATH --rebuild --force"
        exit 0
    fi
fi

BUILD_VER=""

fail() {
    log "ERRORE: $1"
    echo "${BUILD_VER:-$UPSTREAM_VER}" > "$FAIL_FILE"
    notify_user "GNOME Patch FALLITA" "$1 — vedi $LOG_FILE. Ritenta con: sudo $SCRIPT_PATH --rebuild --force" \
        critical dialog-error
    exit 1
}

# Versione sorgente più recente realmente presente in archivio.
# NON si può derivare dal pacchetto installato: dopo un SRU la versione su cui
# era stata fatta l'ultima build sparisce dall'archivio (Ubuntu tiene una sola
# versione per sorgente per suite) e `apt-get source` fallisce per sempre.
archive_source_ver() {
    local v best=""
    while read -r v; do
        [ -n "$v" ] || continue
        if [ -z "$best" ] || dpkg --compare-versions "$v" gt "$best"; then
            best="$v"
        fi
    done < <(apt-cache madison gnome-shell 2>/dev/null \
             | awk -F'|' '$3 ~ /Sources/ { gsub(/^[ \t]+|[ \t]+$/, "", $2); print $2 }')
    printf '%s' "$best"
}

log "Avvio rebuild (installato: $CURRENT_VER)..."

# Attende che i lock apt/dpkg siano liberi (max 10 min)
for _ in $(seq 1 120); do
    fuser /var/lib/dpkg/lock /var/lib/dpkg/lock-frontend /var/lib/apt/lists/lock >/dev/null 2>&1 || break
    sleep 5
done

APT_OPTS=(-o DPkg::Lock::Timeout=600)

apt-get "${APT_OPTS[@]}" update >> "$LOG_FILE" 2>&1 || true

BUILD_VER=$(archive_source_ver)
[ -n "$BUILD_VER" ] || fail "nessun sorgente gnome-shell in archivio (deb-src abilitato in /etc/apt/sources.list.d/*.sources?)"
log "Versione sorgente da compilare: $BUILD_VER"

apt-get "${APT_OPTS[@]}" build-dep gnome-shell -y >> "$LOG_FILE" 2>&1 \
    || fail "apt-get build-dep fallito"

install -d -o "$PATCH_USER" -g "$PATCH_USER" "$BUILD_DIR"
cd "$BUILD_DIR" || fail "BUILD_DIR inaccessibile"
rm -rf gnome-shell-*/ ./*.deb ./*.buildinfo ./*.changes ./*.ddeb

runuser -u "$PATCH_USER" -- apt-get source "gnome-shell=$BUILD_VER" >> "$LOG_FILE" 2>&1 \
    || fail "apt-get source fallito per gnome-shell=$BUILD_VER"

SOURCE_DIR=$(ls -d gnome-shell-*/ 2>/dev/null | head -1)
[ -n "$SOURCE_DIR" ] || fail "sorgenti non trovati dopo apt-get source"
cd "$SOURCE_DIR"

PATCHED_VER="${BUILD_VER}+patched1"
ESCAPED_VER=$(printf '%s' "$BUILD_VER" | sed 's/[.+]/\\&/g')
sed -i "1s/(${ESCAPED_VER})/(${PATCHED_VER})/" debian/changelog
grep -q "(${PATCHED_VER})" debian/changelog || fail "aggiornamento debian/changelog fallito"

patch -p1 < "$PATCH_DIR/GnomeShell_BlurEffect__rounded_corners_mask.patch" >> "$LOG_FILE" 2>&1 \
    || fail "patch GnomeShell non applicabile su $UPSTREAM_VER (va riadattata a mano)"

runuser -u "$PATCH_USER" -- env DEB_BUILD_OPTIONS=nocheck \
    dpkg-buildpackage -b -uc -us -j"$(nproc)" >> "$LOG_FILE" 2>&1 \
    || fail "dpkg-buildpackage fallito"

cd "$BUILD_DIR"
dpkg -i gnome-shell_"${PATCHED_VER}"_*.deb gnome-shell-common_"${PATCHED_VER}"_*.deb >> "$LOG_FILE" 2>&1 \
    || fail "dpkg -i fallito"

# Verifica che la versione installata sia davvero quella patchata
INSTALLED=$(dpkg-query -W -f='${Version}' gnome-shell)
[ "$INSTALLED" = "$PATCHED_VER" ] || fail "versione installata ($INSTALLED) diversa da attesa ($PATCHED_VER)"

echo "$PATCHED_VER" > "$VERSION_FILE"
rm -f "$FAIL_FILE"
log "Build completata: $PATCHED_VER installato."

notify_user "GNOME Patch completata" "Versione $PATCHED_VER installata. Fai logout/login." \
    normal emblem-default
