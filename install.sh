#!/bin/bash
# install.sh — Installazione automatica blur-my-rounded-window-corners
# Eseguire dalla root del repo: bash install.sh

set -e

# ── Colori ────────────────────────────────────────────────────────────────────
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'
CYAN='\033[0;36m'; BOLD='\033[1m'; RESET='\033[0m'

info()    { echo -e "${CYAN}[INFO]${RESET} $*"; }
ok()      { echo -e "${GREEN}[OK]${RESET}   $*"; }
warn()    { echo -e "${YELLOW}[WARN]${RESET} $*"; }
error()   { echo -e "${RED}[ERR]${RESET}  $*"; exit 1; }
section() { echo -e "\n${BOLD}━━━ $* ━━━${RESET}"; }

# ── Variabili ─────────────────────────────────────────────────────────────────
REPO_DIR="$(cd "$(dirname "$0")" && pwd)"
USER_HOME="$HOME"
PATCH_DIR="$USER_HOME/patches"
SCRIPTS_DIR="$USER_HOME/scripts"
EXTENSIONS_DIR="$USER_HOME/.local/share/gnome-shell/extensions"
VERSION_FILE="/var/lib/gnome-blur-patch/version"
LOG_FILE="$USER_HOME/gnome-patch-build.log"
APT_HOOK="/etc/apt/apt.conf.d/99gnome-blur-patch"
BMS_DIR="$EXTENSIONS_DIR/blur-my-shell@aunetx"
RWC_DIR="$EXTENSIONS_DIR/rounded-window-corners@fxgn"
MAIN_PATCH="GnomeShell_BlurEffect__rounded_corners_mask.patch"

# ── Banner ────────────────────────────────────────────────────────────────────
echo -e "${BOLD}"
echo "╔══════════════════════════════════════════════════════╗"
echo "║   blur-my-rounded-window-corners — Installer         ║"
echo "║   Ubuntu / GNOME Shell 49-51                         ║"
echo "╚══════════════════════════════════════════════════════╝"
echo -e "${RESET}"

# ── Controllo: utente non root ────────────────────────────────────────────────
section "Prerequisiti"
if [ "$EUID" -eq 0 ]; then
    error "Non eseguire come root. Usa: bash install.sh"
fi
ok "Utente: $(whoami)"

# ── Controllo: GNOME Shell installato ────────────────────────────────────────
if ! dpkg -l gnome-shell &>/dev/null; then
    error "gnome-shell non trovato. Sei su Ubuntu con GNOME?"
fi
CURRENT_VER=$(dpkg -l gnome-shell | awk '/^ii/{print $3}')
ok "gnome-shell trovato: $CURRENT_VER"

# ── Controllo: struttura repo ─────────────────────────────────────────────────
for f in "patches/$MAIN_PATCH" \
          "scripts/check-and-repatch-gnome.sh" \
          "extensions/blur-my-shell@aunetx.tar.gz" \
          "extensions/rounded-window-corners@fxgn.tar.gz" \
          "etc/apt/apt.conf.d/99gnome-blur-patch"; do
    [ -f "$REPO_DIR/$f" ] || error "File mancante nel repo: $f"
done
ok "Struttura repo verificata"

# ── Controllo: spazio disco ───────────────────────────────────────────────────
AVAIL_GB=$(df -BG "$USER_HOME" | awk 'NR==2{gsub("G",""); print $4}')
if [ "$AVAIL_GB" -lt 4 ]; then
    warn "Spazio disponibile: ${AVAIL_GB}GB — consigliati almeno 4GB per la build"
    read -rp "Continuare comunque? [s/N] " CONFIRM
    [[ "$CONFIRM" =~ ^[sS]$ ]] || exit 0
else
    ok "Spazio disco: ${AVAIL_GB}GB disponibili"
fi

# ── Controllo: sorgenti di gnome-shell scaricabili ───────────────────────────
# Non basta cercare la stringa "deb-src": Ubuntu 24.04+ usa il formato deb822
# (/etc/apt/sources.list.d/*.sources), dove le sorgenti si abilitano aggiungendo
# deb-src alla riga "Types:". Il test affidabile è chiedere ad apt se sa dove
# prendere il sorgente della versione installata.
GNOME_SHELL_VER=$(dpkg-query -W -f='${Version}' gnome-shell 2>/dev/null || true)
GNOME_SHELL_UPSTREAM_VER="${GNOME_SHELL_VER%+patched*}"

source_available() {
    apt-get source --print-uris "gnome-shell=$GNOME_SHELL_UPSTREAM_VER" >/dev/null 2>&1
}

enable_deb_src() {
    local changed=0 f
    # formato deb822 (Ubuntu 24.04+)
    for f in /etc/apt/sources.list.d/*.sources; do
        [ -e "$f" ] || continue
        if grep -qE '^Types:[[:space:]].*\bdeb\b' "$f" && ! grep -qE '^Types:[[:space:]].*\bdeb-src\b' "$f"; then
            sudo sed -i -E 's/^(Types:[[:space:]]+deb)([[:space:]]|$)/\1 deb-src\2/' "$f"
            changed=1
        fi
    done
    # formato one-line legacy
    for f in /etc/apt/sources.list /etc/apt/sources.list.d/*.list; do
        [ -e "$f" ] || continue
        if grep -qE '^[[:space:]]*#[[:space:]]*deb-src' "$f"; then
            sudo sed -i -E 's/^[[:space:]]*#[[:space:]]*deb-src/deb-src/' "$f"
            changed=1
        fi
    done
    return $(( changed ? 0 : 1 ))
}

if source_available; then
    ok "Sorgenti gnome-shell disponibili ($GNOME_SHELL_UPSTREAM_VER)"
else
    warn "Sorgenti gnome-shell non disponibili — abilito deb-src..."
    if enable_deb_src; then
        sudo apt update -q
    fi
    if source_available; then
        ok "deb-src abilitato, sorgenti disponibili"
    else
        error "Impossibile scaricare i sorgenti di gnome-shell=$GNOME_SHELL_UPSTREAM_VER.
       Abilita a mano le sorgenti e rilancia:
         sudo sed -i 's/^Types: deb\$/Types: deb deb-src/' /etc/apt/sources.list.d/ubuntu.sources
         sudo apt update
       Verifica con:
         apt-get source --print-uris gnome-shell=$GNOME_SHELL_UPSTREAM_VER"
    fi
fi

# ── 1. Copia patch ────────────────────────────────────────────────────────────
section "1/5 — Patch"
mkdir -p "$PATCH_DIR"
cp "$REPO_DIR"/patches/* "$PATCH_DIR/"
ok "Patch copiate in $PATCH_DIR"

# ── 2. Copia script ───────────────────────────────────────────────────────────
section "2/5 — Script"
mkdir -p "$SCRIPTS_DIR"
cp "$REPO_DIR/scripts/check-and-repatch-gnome.sh" "$SCRIPTS_DIR/"
chmod +x "$SCRIPTS_DIR/check-and-repatch-gnome.sh"
ok "Script copiato in $SCRIPTS_DIR"

# ── 3. Hook apt ───────────────────────────────────────────────────────────────
section "3/5 — Hook apt"
sudo cp "$REPO_DIR/etc/apt/apt.conf.d/99gnome-blur-patch" "$APT_HOOK"
ok "Hook installato in $APT_HOOK"

# ── 4. Estensioni ─────────────────────────────────────────────────────────────
section "4/5 — Estensioni GNOME"
mkdir -p "$RWC_DIR"

# BMS: pulizia completa prima di estrarre. Il tarball è ora buildato da upstream
# master (non più v72 patchata): senza wipe resterebbero file obsoleti della
# vecchia versione mescolati ai nuovi.
info "Installazione blur-my-shell..."
rm -rf "$BMS_DIR"
mkdir -p "$BMS_DIR"
tar -xzf "$REPO_DIR/extensions/blur-my-shell@aunetx.tar.gz" \
    -C "$BMS_DIR" --strip-components=1
ok "blur-my-shell installata in $BMS_DIR"

info "Installazione rounded-window-corners..."
tar -xzf "$REPO_DIR/extensions/rounded-window-corners@fxgn.tar.gz" \
    -C "$RWC_DIR" --strip-components=1
ok "rounded-window-corners installata in $RWC_DIR"

# Fix GNOME 50: Meta.is_wayland_compositor non più funzione. Idempotente.
RWC_FIX_PATCH="$REPO_DIR/patches/RoundedWindowCorners_gnome50_meta_is_wayland.patch"
if [ -f "$RWC_FIX_PATCH" ] && ! grep -q "typeof Meta.is_wayland_compositor" "$RWC_DIR/manager/utils.js" 2>/dev/null; then
    if ( cd "$RWC_DIR" && patch -p1 --forward < "$RWC_FIX_PATCH" ) >/dev/null 2>&1; then
        ok "Patch RWC GNOME 50 (is_wayland) applicata"
    else
        warn "Patch RWC GNOME 50 fallita (forse già applicata)"
    fi
fi

# Nessuna patch BMS da applicare a runtime: upstream master gestisce nativamente
# sia GNOME 50 (is_wayland via versione shell) sia corner_radius (gi://Blur), e
# BlurMyShell_popup_background_color.patch (colore di background dei popup) è già
# incorporata nel tarball, come per RWC. Va riapplicata solo quando si
# risincronizza il tarball da upstream — vedi README, sezione "Risincronizzare
# BMS da upstream". Le vecchie patch BMS in patches/ sono riferimento storico.

info "Compilazione schemi BMS..."
glib-compile-schemas "$BMS_DIR/schemas/" 2>/dev/null && ok "Schemi compilati" || warn "Compilazione schemi fallita (non bloccante)"

# ── 5. Build gnome-shell patchato ─────────────────────────────────────────────
section "5/5 — Build gnome-shell patchato"

# Se gnome-shell è già patchato non c'è niente da ricostruire: la rebuild serve
# solo dopo un aggiornamento del pacchetto che ha sostituito la versione patchata.
# Usa --rebuild per forzarla comunque.
if [ "$GNOME_SHELL_VER" != "$GNOME_SHELL_UPSTREAM_VER" ] && [ "${1:-}" != "--rebuild" ]; then
    ok "gnome-shell è già patchato ($GNOME_SHELL_VER) — rebuild saltata"
    info "Per forzarla comunque: bash install.sh --rebuild"
else
    info "Avvio build (15-30 minuti)..."
    info "Segui il progresso in un altro terminale con: tail -f $LOG_FILE"
    echo ""

    if sudo bash "$SCRIPTS_DIR/check-and-repatch-gnome.sh" --rebuild --force; then
        echo ""
        ok "Build completata!"
    else
        echo ""
        error "Build fallita. Controlla il log: $LOG_FILE
       Ultime righe:
$(tail -n 15 "$LOG_FILE" 2>/dev/null | sed 's/^/         /')"
    fi
fi

# ── Riepilogo finale ──────────────────────────────────────────────────────────
echo -e "\n${BOLD}━━━ Installazione completata ━━━${RESET}\n"
INSTALLED_VER=$(dpkg -l gnome-shell | awk '/^ii/{print $3}')
echo -e "  gnome-shell installato : ${GREEN}$INSTALLED_VER${RESET}"
echo -e "  Patch registrata       : ${GREEN}$(cat $VERSION_FILE 2>/dev/null)${RESET}"
echo -e "  Hook apt               : ${GREEN}$APT_HOOK${RESET}"
echo -e "  Log build              : $LOG_FILE"
echo ""
echo -e "${BOLD}${YELLOW}► Fai logout/login per attivare il nuovo gnome-shell patchato.${RESET}"
echo ""
echo -e "  Verifica dopo il login:"
echo -e "  ${CYAN}apt-cache policy gnome-shell | head -3${RESET}"
echo ""