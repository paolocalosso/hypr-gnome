#!/usr/bin/env bash
#
# hypr-gnome su niri — installa la sessione di prova accanto a GNOME.
#
#   ./install.sh            barra, tema e configurazione (niente sudo)
#   ./install.sh --system   prima i pacchetti apt e, se manca, niri compilato
#                           dai sorgenti (sudo; la compilazione è lunga)
#   ./install.sh --disable  mette da parte la configurazione (non cancella nulla)
#
# Non tocca GNOME: si sceglie "Niri" dall'ingranaggio della schermata di login.
#
set -euo pipefail

QUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONF="${XDG_CONFIG_HOME:-$HOME/.config}/niri"
SRC="${XDG_CACHE_HOME:-$HOME/.cache}/hypr-gnome"
STAMP="$(date +%Y%m%d-%H%M%S)"
NIRI_TAG=v26.04
XWLS_TAG=v0.8.3
FIRMA="// Scritto da hypr-gnome/niri/install.sh"

ok()   { printf '[OK]   %s\n' "$*"; }
warn() { printf '[WARN] %s\n' "$*"; }
err()  { printf '[ERR]  %s\n' "$*" >&2; }

SYSTEM=0; DISABLE=0
for a in "$@"; do
    case "$a" in
        --system)  SYSTEM=1 ;;
        --disable) DISABLE=1 ;;
        -h|--help) sed -n '3,10p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *)         err "opzione sconosciuta: $a"; exit 2 ;;
    esac
done
[[ $EUID -ne 0 ]] || { err "non lanciarlo come root: sudo viene chiesto quando serve"; exit 1; }

# Su Ubuntu desktop molti ci sono già: elencarli costa nulla e non dà nulla per scontato.
APT_USO=(swaybg fuzzel mako-notifier swaylock brightnessctl playerctl wireplumber
         pipewire pipewire-bin pipewire-pulse wlsunset polkitd network-manager bluez
         xwayland xdg-desktop-portal-gnome xdg-desktop-portal-gtk gnome-keyring
         gsettings-desktop-schemas libglib2.0-bin xdg-utils python3 procps git)
APT_BUILD=(git gcc clang pkg-config libudev-dev libgbm-dev libxkbcommon-dev libegl1-mesa-dev
           libwayland-dev libinput-dev libdbus-1-dev libsystemd-dev libseat-dev
           libpipewire-0.3-dev libpango1.0-dev libdisplay-info-dev libxcb-cursor-dev)

APT_BARRA=(gcc pkg-config libcairo2-dev libpango1.0-dev libxkbcommon-dev)
RUST_MIN=1.92

# File di niri compilato a mano → destinazione (dalla documentazione di niri)
NIRI_FILES=(
    "target/release/niri|/usr/local/bin/niri|755"
    "resources/niri-session|/usr/local/bin/niri-session|755"
    "resources/niri.desktop|/usr/local/share/wayland-sessions/niri.desktop|644"
    "resources/niri-portals.conf|/usr/local/share/xdg-desktop-portal/niri-portals.conf|644"
    "resources/niri.service|/etc/systemd/user/niri.service|644"
    "resources/niri-shutdown.target|/etc/systemd/user/niri-shutdown.target|644"
)

sorgenti() {  # $1 cartella, $2 url, $3 tag
    mkdir -p "$SRC"
    if [[ -d "$SRC/$1/.git" ]]; then
        git -C "$SRC/$1" fetch -q --depth 1 origin tag "$3"
        git -C "$SRC/$1" checkout -q "$3"
    else
        git clone -q --depth 1 --branch "$3" "$2" "$SRC/$1"
    fi
}

# cargo c'è ed è abbastanza recente?
rust_ok() {
    local v
    v="$(cargo --version 2>/dev/null | awk '{print $2}')"
    [[ -n "$v" && "$(printf '%s\n' "$RUST_MIN" "$v" | sort -V | head -1)" == "$RUST_MIN" ]]
}

# Prima di ogni compilazione, così un Rust mancante si scopre subito.
prepara_rust() {
    # rustup lo mette nel PATH solo dal login successivo
    if ! command -v cargo >/dev/null && [[ -x "$HOME/.cargo/bin/cargo" ]]; then
        PATH="$HOME/.cargo/bin:$PATH"
    fi
    if (( SYSTEM )) && ! command -v cargo >/dev/null; then
        sudo apt-get install -y cargo
        hash -r
    fi
    rust_ok && return 0
    if ! command -v cargo >/dev/null; then
        err "manca Rust: ./install.sh --system, oppure https://rustup.rs"
    elif command -v rustup >/dev/null; then
        err "serve Rust $RUST_MIN o successivo: rustup default stable && rustup update"
    else
        err "serve Rust $RUST_MIN o successivo, qui c'è $(cargo --version 2>/dev/null): usa https://rustup.rs"
    fi
    return 1
}

compila() {
    sudo apt-get install -y "${APT_BUILD[@]}"
    if ! command -v niri >/dev/null; then
        echo "Compilo niri $NIRI_TAG…"
        sorgenti niri https://github.com/niri-wm/niri.git "$NIRI_TAG"
        ( cd "$SRC/niri" && cargo build --release --locked )
        local f da a modo
        for f in "${NIRI_FILES[@]}"; do
            IFS='|' read -r da a modo <<<"$f"
            sudo install -Dm"$modo" "$SRC/niri/$da" "$a"
        done
        sudo sed -i 's|^ExecStart=.*niri --session|ExecStart=/usr/local/bin/niri --session|' \
            /etc/systemd/user/niri.service
        systemctl --user daemon-reload || true
        ok "niri in /usr/local/bin"
    fi
    if ! command -v xwayland-satellite >/dev/null; then
        echo "Compilo xwayland-satellite $XWLS_TAG (app X11)…"
        sorgenti xwayland-satellite https://github.com/Supreeeme/xwayland-satellite.git "$XWLS_TAG"
        ( cd "$SRC/xwayland-satellite" && cargo build --release --locked )
        sudo install -Dm755 "$SRC/xwayland-satellite/target/release/xwayland-satellite" \
            /usr/local/bin/xwayland-satellite
        ok "xwayland-satellite in /usr/local/bin"
    fi
}

# Il pacchetto Ubuntu di mako abilita un servizio utente che partirebbe anche in
# GNOME: qui lo avvia sessione.py, solo dentro niri.
servizi() {  # mask | unmask
    command -v systemctl >/dev/null || return 0
    systemctl --user "$1" mako.service >/dev/null 2>&1 \
        || warn "non riuscito: systemctl --user $1 mako.service"
}

nostro() { [[ -f "$CONF/config.kdl" ]] && grep -qF "$FIRMA" "$CONF/config.kdl"; }

if (( DISABLE )); then
    nostro || { warn "$CONF/config.kdl non è di questo installer: non lo tocco"; exit 0; }
    mv "$CONF" "$CONF.bak-hypr-gnome-$STAMP"
    servizi unmask
    ok "configurazione messa da parte in $CONF.bak-hypr-gnome-$STAMP"
    exit 0
fi

if (( SYSTEM )); then
    # La password si chiede una volta sola, all'inizio: tra un sudo e l'altro la
    # compilazione dura più della sua scadenza.
    sudo -v
    ( while sleep 60 && kill -0 $$ 2>/dev/null; do sudo -n -v 2>/dev/null || exit 0; done ) &
    trap 'kill %1 2>/dev/null || true' EXIT
    sudo apt-get update
    sudo apt-get install -y "${APT_USO[@]}"
    # il profilo energetico: non dove c'è già chi se ne occupa, apt lo toglierebbe
    if ! command -v powerprofilesctl >/dev/null && ! command -v tlp >/dev/null \
       && ! command -v tuned-adm >/dev/null; then
        sudo apt-get install -y power-profiles-daemon || warn "profilo energetico non disponibile"
    fi
    # Super+T apre il primo di questi che trova
    if ! command -v xdg-terminal-exec >/dev/null && ! command -v ptyxis >/dev/null \
       && ! command -v tabby >/dev/null && ! command -v foot >/dev/null; then
        sudo apt-get install -y foot
    fi
    prepara_rust || exit 1
    if ! command -v niri >/dev/null || ! command -v xwayland-satellite >/dev/null; then compila; fi
fi

# ── Barra ────────────────────────────────────────────────────────────────────
RUST=0
if (( SYSTEM )) || prepara_rust; then RUST=1; fi
if (( RUST )); then
    (( SYSTEM )) && sudo apt-get install -y "${APT_BARRA[@]}"
    echo "Compilo la barra…"
    if ( cd "$QUI/trilands" && cargo build --release --locked ); then
        ok "barra compilata"
    else
        warn "barra non compilata: ./install.sh --system installa le librerie che servono"
    fi
else
    warn "la barra non viene compilata"
fi

# ── Servizio di Isle ─────────────────────────────────────────────────────────
# Musica, timer, promemoria e calendario li tiene isled, lo stesso di GNOME: se
# c'è già si usa quello. Lo avvia il D-Bus quando la barra lo chiama.
ISLE="$QUI/../extensions/isle"
if [[ -x "$HOME/.local/bin/isled" ]] || command -v isled >/dev/null; then
    ok "servizio di Isle già installato"
elif (( RUST )); then
    echo "Compilo il servizio di Isle…"
    if ( cd "$ISLE" && cargo build --release --locked -p isle-daemon ); then
        DATI="${XDG_DATA_HOME:-$HOME/.local/share}"
        install -Dm755 "$ISLE/target/release/isled" "$HOME/.local/bin/isled"
        mkdir -p "$DATI/dbus-1/services" "${CONF%/*}/systemd/user"
        sed "s|@BINDIR@|$HOME/.local/bin|" "$ISLE/data/io.github.zickrian.isle.Daemon.service" \
            > "$DATI/dbus-1/services/io.github.zickrian.isle.Daemon.service"
        sed "s|@BINDIR@|$HOME/.local/bin|" "$ISLE/data/isled.service" \
            > "${CONF%/*}/systemd/user/isled.service"
        systemctl --user daemon-reload 2>/dev/null || true
        ok "servizio di Isle in ~/.local/bin/isled"
    else
        warn "servizio di Isle non compilato: la barra mostra solo l'orologio"
    fi
fi

# ── Tema ─────────────────────────────────────────────────────────────────────
# Le app GTK leggono il tema da ~/.config/gtk-*: lo collega l'installer principale
# (con backup di quello che c'era). Vale anche per GNOME.
TEMA="$QUI/../css/vince_mag-dark-gruvbox"
if [[ "$(readlink -f "$HOME/.config/gtk-4.0")" == "$(readlink -f "$TEMA/gtk-4.0")" \
   && "$(readlink -f "$HOME/.config/gtk-3.0")" == "$(readlink -f "$TEMA/gtk-3.0")" ]]; then
    ok "tema GTK già collegato"
else
    bash "$QUI/../install.sh" --only theme || warn "tema non collegato: ../install.sh --only theme"
fi

# ── Icone e cursore ──────────────────────────────────────────────────────────
# Gli stessi di GNOME; li scarica e installa l'installer principale.
icone_ok() {
    local n d
    for n in Tela-circle-nord Qogir-Ubuntu-Dark; do
        for d in "$HOME/.icons" "$HOME/.local/share/icons" /usr/share/icons; do
            [[ -d "$d/$n" ]] && continue 2
        done
        return 1
    done
}
if icone_ok; then
    ok "icone e cursore già installati"
elif (( SYSTEM )); then
    bash "$QUI/../install.sh" --system --only icons || warn "icone non installate: ../install.sh --system --only icons"
else
    warn "mancano le icone Tela-circle o il cursore Qogir → ./install.sh --system"
fi

mkdir -p "$CONF"
if [[ -e "$CONF/config.kdl" || -L "$CONF/config.kdl" ]] && ! nostro; then
    mv "$CONF/config.kdl" "$CONF/config.kdl.bak-hypr-gnome-$STAMP"
    ok "la tua configurazione di prima è in $CONF/config.kdl.bak-hypr-gnome-$STAMP"
fi
if [[ ! -e "$CONF/local.kdl" ]]; then
    cat > "$CONF/local.kdl" <<'EOF'
// Impostazioni di questo PC: vincono su quelle del repository.
// I nomi dei monitor: niri msg outputs
//
// output "eDP-1" {
//     scale 1.25
//     position x=0 y=0
// }
EOF
fi
python3 "$QUI/sessione.py" --colori
cat > "$CONF/config.kdl" <<EOF
$FIRMA: non modificarlo, usa local.kdl.
include "$QUI/config.kdl"
include "colors.kdl"
include "local.kdl"
environment { AFFIANCA "$QUI/affianca.py"; }
spawn-at-startup "$QUI/sessione.py"
EOF
servizi mask

if command -v niri >/dev/null; then
    niri validate -c "$CONF/config.kdl" || { err "configurazione non valida per $(niri --version)"; exit 1; }
fi
ok "configurazione in $CONF"

mancano=()
for c in niri xwayland-satellite swaybg fuzzel mako swaylock wpctl pw-dump wlsunset \
         brightnessctl playerctl nmcli bluetoothctl gsettings xdg-open; do
    command -v "$c" >/dev/null || mancano+=("$c")
done
[[ -x "$QUI/trilands/target/release/trilands" ]] || command -v trilands >/dev/null || mancano+=("trilands (la barra)")
[[ -x "$HOME/.local/bin/isled" ]] || command -v isled >/dev/null || mancano+=("isled (Isle)")
if (( ${#mancano[@]} )); then
    warn "mancano: ${mancano[*]} → ./install.sh --system"
else
    ok "tutto pronto: esci dalla sessione e al login scegli Niri dall'ingranaggio"
fi
