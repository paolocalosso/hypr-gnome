#!/bin/bash
#
# Tema GTK, icone e cursore di hypr-gnome quando il tema di Omarchy è hypr-gnome;
# con un altro tema toglie i suoi e lascia fare a Omarchy.
#
#   tema-app.sh <nome del tema>
#
# Lo chiama il gancio ~/.config/omarchy/hooks/theme-set.d/hypr-gnome, che Omarchy
# esegue a ogni cambio di tema.
#
set -uo pipefail

export OMARCHY_PATH="${OMARCHY_PATH:-/usr/share/omarchy}"
QUI="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
CONF="${XDG_CONFIG_HOME:-$HOME/.config}"
INIZIO="/* hypr-gnome: inizio */"
FINE="/* hypr-gnome: fine */"

senza_blocco() { awk -v i="$INIZIO" -v f="$FINE" '$0 == i {salta = 1} !salta; $0 == f {salta = 0}' "$1"; }

icona() {
    local d
    for d in "$HOME/.local/share/icons" "$HOME/.icons" /usr/share/icons; do
        [[ -d "$d/$1" ]] && return 0
    done
    return 1
}

imposta() {
    [[ -n "${DBUS_SESSION_BUS_ADDRESS:-}" ]] || return 0
    gsettings set org.gnome.desktop.interface "$1" "$2"
}

# gtk.css dell'utente: si tocca solo il blocco tra i due segni.
for v in 3.0 4.0; do
    css="$CONF/gtk-$v/gtk.css"
    altro=""
    [[ -f "$css" ]] && altro="$(senza_blocco "$css")"
    if [[ "${1:-}" == hypr-gnome ]]; then
        accento="$(omarchy-theme-color accent)"
        [[ "$accento" =~ ^#[0-9a-fA-F]{6}$ ]] || accento="#83a598"
        mkdir -p "$CONF/gtk-$v"
        {
            printf '%s\n@import url("file://%s/gtk/gtk-%s/gtk.css");\n' "$INIZIO" "$QUI" "$v"
            # su GTK 4 il blur dietro la finestra va chiesto: lo stesso foglio di Omarchy
            [[ $v == 3.0 ]] || printf '@import url("file://%s/default/gtk/glass.css");\n' "$OMARCHY_PATH"
            printf '@define-color hypr_accent %s;\n%s\n' "$accento" "$FINE"
            [[ -z "$altro" ]] || printf '%s\n' "$altro"
        } > "$css.tmp" && mv "$css.tmp" "$css"
    elif [[ -f "$css" ]] && grep -qxF "$INIZIO" "$css"; then
        printf '%s\n' "$altro" > "$css.tmp" && mv "$css.tmp" "$css"
    fi
done

if [[ "${1:-}" == hypr-gnome ]]; then
    icona Tela-circle-nord && imposta icon-theme Tela-circle-nord
    if icona Qogir-Ubuntu-Dark; then
        imposta cursor-theme Qogir-Ubuntu-Dark
        hyprctl setcursor Qogir-Ubuntu-Dark 24 >/dev/null 2>&1
    fi
elif [[ -n "${DBUS_SESSION_BUS_ADDRESS:-}" ]] \
     && [[ "$(gsettings get org.gnome.desktop.interface cursor-theme)" == "'Qogir-Ubuntu-Dark'" ]]; then
    gsettings reset org.gnome.desktop.interface cursor-theme
fi
exit 0
