#!/bin/bash
#
# hypr-gnome su Omarchy — aggiunge solo quello che Omarchy non ha già.
#
#   ./install.sh                 installa, o aggiorna dopo un git pull (niente sudo)
#   ./install.sh --millnautilus  in più: Millnautilus come file manager
#   ./install.sh --senza-icone   non scarica le icone Tela-circle e i cursori Qogir
#   ./install.sh --disable       rimette Omarchy com'era (non cancella nulla)
#
# Va lanciato da un terminale dentro la sessione di Omarchy. Non tocca i file di
# Omarchy: usa temi, plugin e ganci dell'utente.
#
set -euo pipefail

QUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONF="$HOME/.config"
DATI="$HOME/.local/share/hypr-gnome"
STATO="$HOME/.local/state/hypr-gnome"
TEMA="$CONF/omarchy/themes/hypr-gnome"
PLUGIN="$CONF/omarchy/plugins"
GANCIO="$CONF/omarchy/hooks/theme-set.d/hypr-gnome"
HYPR="$CONF/hypr/hyprland.lua"
RIGA='require("hypr.hypr-gnome") -- hypr-gnome'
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
if [[ -z "${OMARCHY_PATH:-}" ]] || ! command -v omarchy-shell >/dev/null; then
    err "questa non è una sessione Omarchy (manca OMARCHY_PATH)"; exit 1
fi
if [[ ! -d "$OMARCHY_PATH/shell/plugins/bar" || ! -f "$OMARCHY_PATH/default/hypr/workspace-modes.lua" ]]; then
    err "serve Omarchy 4.6 o successivo: omarchy update"; exit 1
fi
hyprctl -j monitors >/dev/null 2>&1 || { err "Hyprland non risponde: lancialo da un terminale del desktop"; exit 1; }
[[ "$(omarchy-shell shell ping 2>/dev/null)" ]] || { err "la shell di Omarchy non risponde: omarchy restart shell"; exit 1; }
[[ -f "$HYPR" ]] || { err "manca $HYPR: omarchy refresh hyprland"; exit 1; }

ferma_accento() { pkill -u "$EUID" -f "^python3 $DATI/accento.py --segui\$" || true; }
prima() { sed -n "s/^$1=//p" "$STATO/prima" 2>/dev/null; }

# ── Togliere ─────────────────────────────────────────────────────────────────
if (( DISABLE )); then
    [[ -d "$STATO" ]] || { warn "hypr-gnome non risulta installato"; exit 0; }
    ferma_accento
    sed -i "\|^$RIGA\$|d" "$HYPR"
    for p in hypr-gnome.isole hypr-gnome.isle; do
        [[ -d "$PLUGIN/$p" ]] && { omarchy-plugin-disable "$p" || true; }
    done
    if [[ "$(prima media)" == no ]]; then omarchy-plugin-disable omarchy.media || true; fi
    # il tema di prima, che col gancio toglie anche quello GTK
    if [[ "$(cat "$HOME/.local/state/omarchy/current/theme.name" 2>/dev/null)" == hypr-gnome ]]; then
        OMARCHY_THEME_WAIT=1 omarchy-theme-set "$(prima tema)" </dev/null || warn "scegli un tema con Super+Ctrl+T"
    fi
    omarchy-bar background "$(prima barra)" || warn "sfondo della barra: omarchy bar background none"
    omarchy-hyprland-workspace-layout-default "$(prima disposizione)" || warn "disposizione: menù Omarchy, Appearance"
    via="$STATO.tolto-$STAMP"
    mkdir -p "$via"
    for f in "$TEMA" "$PLUGIN/hypr-gnome.isole" "$PLUGIN/hypr-gnome.isle" "$GANCIO" \
             "$CONF/hypr/hypr-gnome.lua" "$DATI" "$STATO"; do
        [[ -e "$f" ]] || continue
        # con il percorso che avevano nella home: due si chiamano uguale
        mkdir -p "$via/$(dirname "${f#"$HOME"/}")"
        mv "$f" "$via/${f#"$HOME"/}"
    done
    omarchy-shell -q shell rescanPlugins || true
    omarchy-restart-hyprctl || true
    ok "Omarchy com'era; i file di hypr-gnome sono in $via"
    exit 0
fi

# ── Com'era, per --disable ───────────────────────────────────────────────────
NUOVA=0
if [[ ! -f "$STATO/prima" ]]; then
    NUOVA=1
    mkdir -p "$STATO"
    cp "$HYPR" "$STATO/hyprland.lua"
    [[ ! -f "$CONF/omarchy/shell.json" ]] || cp "$CONF/omarchy/shell.json" "$STATO/shell.json"
    media=no
    if [[ "$(omarchy-shell shell listShellConfig)" == *'"omarchy.media"'* ]]; then media=sì; fi
    {
        echo "tema=$(cat "$HOME/.local/state/omarchy/current/theme.name" 2>/dev/null || echo tokyo-night)"
        echo "barra=$(omarchy-bar background)"
        echo "disposizione=$(omarchy-hyprland-workspace-layout-default)"
        echo "media=$media"
    } > "$STATO/prima.tmp"
    mv "$STATO/prima.tmp" "$STATO/prima"
fi

# ── File ─────────────────────────────────────────────────────────────────────
# Copie, non collegamenti al repository: spostarlo non deve rompere il login.
mkdir -p "$DATI/gtk" "$TEMA/backgrounds" "$PLUGIN" "${GANCIO%/*}"
install -m755 "$QUI/accento.py" "$QUI/tema-app.sh" "$DATI/"
for v in 3.0 4.0; do
    mkdir -p "$DATI/gtk/gtk-$v"
    cp -r "$QUI/../css/vince_mag-dark-gruvbox/gtk-$v/"{assets,gtk.css,hypr-accent.css} "$DATI/gtk/gtk-$v/"
    # un foglio di Unite che esiste solo sul PC con GNOME
    sed -i '/^@import url(.*unite@hardpixel/d' "$DATI/gtk/gtk-$v/gtk.css"
done

accento="$(sed -n 's/^accent = //p' "$TEMA/colors.toml" 2>/dev/null || true)"
cp "$QUI"/tema/* "$TEMA/"
[[ "$accento" =~ ^\"#[0-9a-fA-F]{6}\"$ ]] && sed -i "s/^accent = .*/accent = $accento/" "$TEMA/colors.toml"
# gli sfondi del formato dello schermo; i tuoi vanno in ~/.config/omarchy/backgrounds/hypr-gnome
formato=1920x1080
if hyprctl -j monitors | jq -e 'any(.[]; .width * 10 == .height * 16)' >/dev/null; then formato=1920x1200; fi
cp "$QUI/../wallpapers/$formato/"*.{jpg,png} "$TEMA/backgrounds/" 2>/dev/null || true
ok "tema e sfondi ($formato)"

for p in isole isle; do
    mkdir -p "$PLUGIN/hypr-gnome.$p"
    cp "$QUI/plugin/$p/"* "$PLUGIN/hypr-gnome.$p/"
    omarchy-plugin-validate "$PLUGIN/hypr-gnome.$p" >/dev/null || { err "plugin $p non valido per questo Omarchy"; exit 1; }
done

printf '#!/bin/bash\nexec "$HOME/.local/share/hypr-gnome/tema-app.sh" "$1"\n' > "$GANCIO"
chmod +x "$GANCIO"

ok "file copiati"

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

# ── Si accende tutto ─────────────────────────────────────────────────────────
# Hyprland rilegge da sé a ogni modifica: per ultimo, a disco fermo.
cp "$QUI/hypr-gnome.lua" "$CONF/hypr/hypr-gnome.lua"
if ! grep -qxF "$RIGA" "$HYPR"; then
    [[ -z "$(tail -c1 "$HYPR")" ]] || echo >> "$HYPR"
    printf '%s\n' "$RIGA" >> "$HYPR"
fi
omarchy-shell shell rescanPlugins >/dev/null
accendi() {  # $1 plugin, poi dove metterlo
    local p="$1"; shift
    if [[ "$(omarchy-shell shell listShellConfig)" == *"\"$p\""* ]]; then return 0; fi
    omarchy-plugin-enable "$p" "$@" >/dev/null || warn "plugin $p non attivato: omarchy plugin enable $p"
}
if (( NUOVA )); then
    accendi hypr-gnome.isole --section left --index 0
    accendi hypr-gnome.isle --section centerEnd --index 0
    accendi omarchy.media --section centerBegin
    omarchy-bar background glassy >/dev/null
    omarchy-hyprland-workspace-layout-default floating
    OMARCHY_THEME_WAIT=1 omarchy-theme-set hypr-gnome </dev/null
else
    # aggiornamento: le scelte fatte da te dopo restano
    omarchy-theme-refresh </dev/null
    omarchy-restart-hyprctl || true
fi

ferma_accento
setsid "$DATI/accento.py" --segui >/dev/null 2>&1 </dev/null &

if (( MILL )); then
    if bash "$QUI/../install.sh" --only millnautilus >/dev/null </dev/null; then ok "Millnautilus, predefinito per le cartelle"
    else warn "Millnautilus non installato"; fi
fi

errori="$(hyprctl configerrors 2>/dev/null | sed '/^$/d;/^no errors/d')"
if [[ -n "$errori" ]]; then
    err "Hyprland segnala:"; printf '%s\n' "$errori" >&2; exit 1
fi
ok "tutto pronto: sfondo con Super+Ctrl+Spazio, scorciatoie con Super+K"
