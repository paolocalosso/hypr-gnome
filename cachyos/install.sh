#!/bin/bash
#
# hypr-gnome su CachyOS (Hyprland + Noctalia) — aggiunge solo quello che manca.
#
#   ./install.sh                 installa, o aggiorna dopo un git pull (niente sudo)
#   ./install.sh --millnautilus  in più: Millnautilus come file manager
#   ./install.sh --senza-icone   non scarica le icone Tela-circle e i cursori Qogir
#   ./install.sh --disable       rimette CachyOS com'era (non cancella nulla)
#
# Va lanciato da un terminale dentro la sessione Hyprland. I file di CachyOS
# restano suoi: si aggiungono una riga a hyprland.lua e un blocco ai gtk.css.
#
set -euo pipefail

QUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONF="$HOME/.config"
DATI="$HOME/.local/share/hypr-gnome"
STATO="$HOME/.local/state/hypr-gnome"
HYPR="$CONF/hypr/hyprland.lua"
NOCT="$CONF/noctalia"
RIGA='require("hypr-gnome") -- hypr-gnome'
INIZIO="/* hypr-gnome: inizio */"
FINE="/* hypr-gnome: fine */"
STAMP="$(date +%Y%m%d-%H%M%S)"

ok()   { printf '[OK]   %s\n' "$*"; }
warn() { printf '[WARN] %s\n' "$*"; }
err()  { printf '[ERR]  %s\n' "$*" >&2; }

DISABLE=0; MILL=0; ICONE=1
for a in "$@"; do
    case "$a" in
        --disable)      DISABLE=1 ;;
        --millnautilus) MILL=1 ;;
        --senza-icone)  ICONE=0 ;;
        -h|--help)      sed -n '3,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *)              err "opzione sconosciuta: $a"; exit 2 ;;
    esac
done

# ── Controlli ────────────────────────────────────────────────────────────────
[[ $EUID -ne 0 ]] || { err "non lanciarlo come root"; exit 1; }
if ! command -v noctalia >/dev/null || [[ ! -f "$HYPR" || ! -d "$CONF/hypr/config" ]]; then
    err "serve CachyOS con l'edizione Hyprland (Noctalia): pacchetto cachyos-hypr-noctalia"; exit 1
fi
hyprctl monitors >/dev/null 2>&1 || { err "Hyprland non risponde: lancialo da un terminale del desktop"; exit 1; }
noctalia msg status >/dev/null 2>&1 || { err "Noctalia non risponde: è avviata?"; exit 1; }
for c in python3 ffmpeg git gsettings; do
    command -v "$c" >/dev/null || { err "manca $c: sudo pacman -S --needed python ffmpeg git glib2"; exit 1; }
done

prima() { sed -n "s/^$1=//p" "$STATO/prima" 2>/dev/null; }
interfaccia() { gsettings "$1" org.gnome.desktop.interface "${@:2}"; }
colori() { local s n; read -r s n <<< "$1"; noctalia msg color-scheme-set "$s" "$n" >/dev/null; }
senza_blocco() { awk -v i="$INIZIO" -v f="$FINE" '$0 == i {salta = 1} !salta; $0 == f {salta = 0}' "$1"; }

# ── Togliere ─────────────────────────────────────────────────────────────────
if (( DISABLE )); then
    [[ -f "$STATO/prima" ]] || { warn "hypr-gnome non risulta installato"; exit 0; }
    via="$STATO.tolto-$STAMP"
    togli() {
        local f
        for f in "$@"; do
            [[ -e "$f" ]] || continue
            # con il percorso che avevano nella home
            mkdir -p "$via/$(dirname "${f#"$HOME"/}")"
            mv "$f" "$via/${f#"$HOME"/}"
        done
    }
    togli "$NOCT/hypr-gnome.toml"
    noctalia msg config-reload >/dev/null
    if [[ "$(noctalia msg color-scheme-get)" == "custom hypr-gnome" ]]; then
        colori "$(prima colori)" || warn "scegli i colori da Super+Z"
    fi
    sfondo="$(noctalia msg wallpaper-get)"
    if [[ "$sfondo" == "$DATI/"* ]]; then
        noctalia msg wallpaper-set "$(prima sfondo)" >/dev/null || warn "scegli uno sfondo con Super+Shift+W"
    fi
    for p in timer lyrics; do
        [[ "$(prima "$p")" == sì ]] || noctalia msg plugins disable "noctalia/$p" >/dev/null 2>&1 || true
    done
    sed -i "\|^$RIGA\$|d" "$HYPR"
    for v in 3.0 4.0; do
        css="$CONF/gtk-$v/gtk.css"
        if [[ -f "$css" ]] && grep -qxF "$INIZIO" "$css"; then
            senza_blocco "$css" > "$css.tmp"; cat "$css.tmp" > "$css"; rm "$css.tmp"
        fi
    done
    [[ "$(interfaccia get icon-theme)" != "'Tela-circle-nord'" ]] || interfaccia set icon-theme "$(prima icone)"
    if [[ "$(interfaccia get cursor-theme)" == "'Qogir-Ubuntu-Dark'" ]]; then
        interfaccia set cursor-theme "$(prima cursore)"
        hyprctl setcursor "$(prima cursore)" 24 >/dev/null || true
    fi
    togli "$NOCT/palettes/hypr-gnome.json" "$CONF/hypr/hypr-gnome.lua" "$DATI" "$STATO"
    hyprctl reload >/dev/null
    ok "CachyOS com'era; i file di hypr-gnome sono in $via"
    exit 0
fi

# ── Com'era, per --disable ───────────────────────────────────────────────────
NUOVA=0
if [[ ! -f "$STATO/prima" ]]; then
    NUOVA=1
    mkdir -p "$STATO"
    cp "$HYPR" "$STATO/hyprland.lua"
    cp "$HOME/.local/state/noctalia/settings.toml" "$STATO/noctalia-settings.toml" 2>/dev/null || true
    plugin="$(noctalia msg config-get plugins.enabled 2>/dev/null || true)"
    {
        echo "colori=$(noctalia msg color-scheme-get)"
        echo "sfondo=$(noctalia msg wallpaper-get)"
        echo "icone=$(interfaccia get icon-theme | tr -d "'")"
        echo "cursore=$(interfaccia get cursor-theme | tr -d "'")"
        for p in timer lyrics; do
            if [[ "$plugin" == *"noctalia/$p"* ]]; then echo "$p=sì"; else echo "$p=no"; fi
        done
    } > "$STATO/prima.tmp"
    mv "$STATO/prima.tmp" "$STATO/prima"
fi

# ── File ─────────────────────────────────────────────────────────────────────
# Copie, non collegamenti al repository: spostarlo non deve rompere il login.
mkdir -p "$DATI"/{gtk,tema,sfondi} "$NOCT/palettes"
install -m755 "$QUI/accento.py" "$DATI/"
cp "$QUI"/tema/*.css "$DATI/tema/"
for v in 3.0 4.0; do
    mkdir -p "$DATI/gtk/gtk-$v" "$CONF/gtk-$v"
    cp -r "$QUI/../css/vince_mag-dark-gruvbox/gtk-$v/"{assets,gtk.css} "$DATI/gtk/gtk-$v/"
    # l'accento lo scrive Noctalia: non si azzera a ogni aggiornamento
    [[ -f "$DATI/gtk/gtk-$v/hypr-accent.css" ]] \
        || cp "$QUI/../css/vince_mag-dark-gruvbox/gtk-$v/hypr-accent.css" "$DATI/gtk/gtk-$v/"
    # un foglio di Unite che esiste solo sul PC con GNOME
    sed -i '/^@import url(.*unite@hardpixel/d' "$DATI/gtk/gtk-$v/gtk.css"
    # in fondo, dopo i colori di Noctalia; si tocca solo il blocco tra i due segni
    css="$CONF/gtk-$v/gtk.css"
    altro=""
    [[ ! -f "$css" ]] || altro="$(senza_blocco "$css")"
    {
        [[ -z "$altro" ]] || printf '%s\n' "$altro"
        printf '%s\n@import url("file://%s/gtk/gtk-%s/gtk.css");\n' "$INIZIO" "$DATI" "$v"
        [[ $v == 3.0 ]] || printf '@import url("file://%s/tema/vetro.css");\n' "$DATI"
        printf '%s\n' "$FINE"
    } > "$css.tmp"
    cat "$css.tmp" > "$css"; rm "$css.tmp"
done
ok "tema GTK"

# gli sfondi del formato dello schermo; altri tuoi si aggiungono in $DATI/sfondi
formato=1920x1080
if hyprctl monitors | awk '$1 ~ /^[0-9]+x[0-9]+@/ {split($1, m, /[x@]/); if (m[1] * 10 == m[2] * 16) s = 1} END {exit !s}'; then
    formato=1920x1200
fi
cp "$QUI/../wallpapers/$formato/"*.{jpg,png} "$DATI/sfondi/" 2>/dev/null || true
ok "sfondi ($formato)"

# ── Icone e cursore ──────────────────────────────────────────────────────────
icona() { [[ -d "$HOME/.local/share/icons/$1" || -d "/usr/share/icons/$1" ]]; }
if (( ICONE )) && ! { icona Tela-circle-nord && icona Qogir-Ubuntu-Dark; }; then
    src="$HOME/.cache/hypr-gnome"
    mkdir -p "$src" "$HOME/.local/share/icons"
    scarica() { [[ -d "$src/$1/.git" ]] || git clone -q --depth 1 "https://github.com/vinceliuice/$1.git" "$src/$1"; }
    echo "Scarico icone e cursori…"
    # di Qogir serve solo il cursore, che nel progetto è già pronto
    if scarica Tela-circle-icon-theme && scarica Qogir-icon-theme \
       && ( cd "$src/Tela-circle-icon-theme" && bash ./install.sh -d "$HOME/.local/share/icons" nord >/dev/null 2>&1 ) \
       && mkdir -p "$HOME/.local/share/icons/Qogir-Ubuntu-Dark" \
       && cp -r "$src/Qogir-icon-theme/src/cursors/dist-Ubuntu-Dark/." "$HOME/.local/share/icons/Qogir-Ubuntu-Dark/"
    then ok "icone e cursori"
    else warn "icone non installate (rete?): rilancia ./install.sh"; fi
fi
if (( ICONE )) && icona Tela-circle-nord; then interfaccia set icon-theme Tela-circle-nord; fi
if (( ICONE )) && icona Qogir-Ubuntu-Dark; then
    interfaccia set cursor-theme Qogir-Ubuntu-Dark
    hyprctl setcursor Qogir-Ubuntu-Dark 24 >/dev/null || true
fi

# ── Noctalia ─────────────────────────────────────────────────────────────────
tavolozza="$NOCT/palettes/hypr-gnome.json"
accento="$(sed -n 's/^    "primary": "\(#[0-9a-fA-F]\{6\}\)".*/\1/p' "$tavolozza" 2>/dev/null || true)"
sed "s/^\(    \"primary\": \"\)#[0-9a-fA-F]*/\1${accento:-#83a598}/" "$QUI/tema/hypr-gnome.json" > "$tavolozza.tmp"
mv "$tavolozza.tmp" "$tavolozza"
cp "$QUI/noctalia.toml" "$NOCT/hypr-gnome.toml.tmp"
mv "$NOCT/hypr-gnome.toml.tmp" "$NOCT/hypr-gnome.toml"
noctalia config validate >/dev/null || { err "Noctalia non accetta la configurazione: noctalia config validate"; exit 1; }
noctalia msg config-reload >/dev/null
if (( NUOVA )); then
    # le scelte già fatte nelle Impostazioni vincono sui file: colori e sfondo si dicono a lei
    [[ "$(noctalia msg color-scheme-get)" == "custom hypr-gnome" ]] || colori "custom hypr-gnome"
    noctalia msg wallpaper-set "$DATI/sfondi/01_$formato.jpg" >/dev/null || warn "scegli uno sfondo con Super+Shift+W"
fi
# si scaricano dal repository ufficiale, in sottofondo: se ne chiede uno alla volta
for p in timer lyrics; do
    scaricato="$HOME/.local/state/noctalia/plugins/materialized/official/$p/plugin.toml"
    # se poi l'hai spento tu, resta spento
    if [[ -f "$scaricato" ]] && { (( ! NUOVA )) || [[ "$(noctalia msg config-get plugins.enabled)" == *"noctalia/$p"* ]]; }; then continue; fi
    noctalia msg plugins enable "noctalia/$p" >/dev/null 2>&1 || true
    for (( i = 0; i < 90; i++ )); do [[ ! -f "$scaricato" ]] || break; sleep 1; done
    [[ -f "$scaricato" ]] || warn "plugin $p non scaricato (rete?): rilancia ./install.sh"
done
if [[ "$(noctalia msg config-get bar.default.start)" != *group:sinistra* ]]; then
    warn "la barra l'hai cambiata dalle Impostazioni, e quelle vincono: Super+Z, Bar, ripristina"
fi
ok "barra, colori, timer e testi"

# ── Hyprland ─────────────────────────────────────────────────────────────────
# Rilegge da sé a ogni modifica: per ultimo, a disco fermo.
cp "$QUI/hypr-gnome.lua" "$CONF/hypr/hypr-gnome.lua"
if ! grep -qxF "$RIGA" "$HYPR"; then
    [[ -z "$(tail -c1 "$HYPR")" ]] || echo >> "$HYPR"
    printf '%s\n' "$RIGA" >> "$HYPR"
fi
hyprctl reload >/dev/null

"$DATI/accento.py" || warn "accento non aggiornato: $DATI/accento.py"

if (( MILL )); then
    if bash "$QUI/../install.sh" --only millnautilus >/dev/null </dev/null; then ok "Millnautilus, predefinito per le cartelle"
    else warn "Millnautilus non installato"; fi
fi

errori="$(hyprctl configerrors 2>/dev/null | sed '/^$/d;/^no errors/d')"
if [[ -n "$errori" ]]; then
    err "Hyprland segnala:"; printf '%s\n' "$errori" >&2; exit 1
fi
ok "tutto pronto: sfondo con Super+Shift+W, impostazioni con Super+Z"
