#!/usr/bin/env bash
#
# hypr-gnome — installa in un colpo solo tutte le estensioni, il tema GTK e
# (con --system) gnome-shell patchato e la schermata GDM.
#
#   ./install.sh                 parte utente: estensioni + tema (niente sudo)
#   ./install.sh --pull          git pull --ff-only, poi come sopra
#   ./install.sh --system        in più: gnome-shell patchato e gdm-custom (sudo)
#   ./install.sh --only a,b      solo i componenti indicati
#   ./install.sh --skip a,b      tutti tranne quelli indicati
#   ./install.sh --list          elenca i componenti
#   ./install.sh --reconfigure   rifà le domande del file locale (local.conf)
#   ./install.sh --force         passa --force agli installer *-patched
#   ./install.sh --no-enable     non abilita le estensioni
#
# Ogni estensione già installata viene salvata prima in
#   ~/.local/share/gnome-shell/extensions/<uuid>.bak-<data>.tar.gz
# e i link del tema vecchi in ~/.config/gtk-*.bak-hypr-gnome-<data>.
#
# Su Wayland il codice nuovo delle estensioni si carica solo dopo logout/login.
#
set -uo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONF="$REPO/local.conf"
EXT_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions"
STAMP="$(date +%Y%m%d-%H%M%S)"

BOLD=$'\e[1m'; GREEN=$'\e[32m'; YELLOW=$'\e[33m'; RED=$'\e[31m'; RESET=$'\e[0m'
[[ -t 1 ]] || { BOLD=; GREEN=; YELLOW=; RED=; RESET=; }
section() { printf '\n%s━━━ %s ━━━%s\n' "$BOLD" "$*" "$RESET"; }
ok()      { printf '%s[OK]%s   %s\n' "$GREEN" "$RESET" "$*"; }
warn()    { printf '%s[WARN]%s %s\n' "$YELLOW" "$RESET" "$*"; }
err()     { printf '%s[ERR]%s  %s\n' "$RED" "$RESET" "$*" >&2; }

# Componenti utente, nell'ordine di installazione.
USER_COMPONENTS=(
    bms-rwc hidetopbar openbar omnipanel global-menu
    hypr-motion hypr-paper wallpapers menu-switch-animation
    shell-desktop-icons gnome-spotlight isle theme millnautilus
)
SYSTEM_COMPONENTS=(gnome-shell theme-root icons gdm)

describe() {
    case "$1" in
        bms-rwc)               echo "Blur My Shell + Rounded Window Corners (tarball patchati)" ;;
        hidetopbar)            echo "Hide Top Bar patchata" ;;
        openbar)               echo "Open Bar patchata (Trilands)" ;;
        omnipanel)             echo "OmniPanel patchata (solo se attivata in local.conf)" ;;
        global-menu)           echo "Global Menu" ;;
        hypr-motion)           echo "Hypr Motion (animazioni finestre)" ;;
        hypr-paper)            echo "Hypr Paper (sfondi)" ;;
        wallpapers)            echo "Raccolta di sfondi del repo come cartella di Hypr Paper (risoluzione da local.conf)" ;;
        menu-switch-animation) echo "Menu Switch Animation" ;;
        shell-desktop-icons)   echo "Shell Desktop Icons" ;;
        gnome-spotlight)       echo "Launchpad Search / gnome-spotlight (build con bun, che installa se manca)" ;;
        isle)                  echo "Isle (isola stile Dynamic Island; build Rust con cargo)" ;;
        millnautilus)          echo "Millnautilus (file manager: .desktop, D-Bus FileManager1, predefinito per le cartelle)" ;;
        theme)                 echo "Tema GTK vince_mag-dark-gruvbox (link ~/.themes, gtk-3.0, gtk-4.0)" ;;
        gnome-shell)           echo "gnome-shell patchato + hook apt (sudo, solo con --system)" ;;
        icons)                 echo "Icone Tela-circle nord e cursori Qogir in /usr/share/icons (da GitHub, sudo, solo con --system)" ;;
        theme-root)            echo "Tema GTK anche per le app aperte da root (link in /root, sudo, solo con --system)" ;;
        gdm)                   echo "Schermata di login GDM (sudo, interattivo, solo con --system)" ;;
    esac
}

usage() { sed -n '3,22p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

# ── Opzioni ───────────────────────────────────────────────────────────────────
SYSTEM=0; PULL=0; FORCE=0; ENABLE=1; RECONF=0; ONLY=""; SKIP=""
while (( $# )); do
    case "$1" in
        --system)      SYSTEM=1 ;;
        --pull)        PULL=1 ;;
        --force)       FORCE=1 ;;
        --no-enable)   ENABLE=0 ;;
        --reconfigure) RECONF=1 ;;
        --only)        ONLY="${2:?--only vuole un elenco}"; shift ;;
        --only=*)      ONLY="${1#*=}" ;;
        --skip)        SKIP="${2:?--skip vuole un elenco}"; shift ;;
        --skip=*)      SKIP="${1#*=}" ;;
        --list)
            for c in "${USER_COMPONENTS[@]}" "${SYSTEM_COMPONENTS[@]}"; do
                printf '  %-22s %s\n' "$c" "$(describe "$c")"
            done
            exit 0 ;;
        -h|--help)     usage; exit 0 ;;
        *)             err "opzione sconosciuta: $1"; usage; exit 2 ;;
    esac
    shift
done

[[ $EUID -ne 0 ]] || { err "non lanciarlo come root: usa il tuo utente (sudo viene chiesto quando serve)"; exit 1; }

in_list() { [[ ",$2," == *",$1,"* ]]; }
wanted() {
    local c="$1"
    if [[ -n "$ONLY" ]]; then in_list "$c" "$ONLY" || return 1; fi
    if [[ -n "$SKIP" ]]; then in_list "$c" "$SKIP" && return 1; fi
    return 0
}

# ── git pull ──────────────────────────────────────────────────────────────────
if (( PULL )); then
    section "git pull"
    if git -C "$REPO" pull --ff-only; then
        # Il pull può aver cambiato questo stesso script: rilancia quello nuovo.
        args=()
        (( SYSTEM )) && args+=(--system)
        (( FORCE ))  && args+=(--force)
        (( ENABLE )) || args+=(--no-enable)
        (( RECONF )) && args+=(--reconfigure)
        [[ -n "$ONLY" ]] && args+=(--only "$ONLY")
        [[ -n "$SKIP" ]] && args+=(--skip "$SKIP")
        exec bash "$REPO/install.sh" ${args[@]+"${args[@]}"}
    else
        err "git pull non riuscito: risolvi a mano e rilancia"
        exit 1
    fi
fi

# ── File locale per PC (non versionato) ───────────────────────────────────────
ask_yes_no() {
    # $1 domanda, $2 default (y/n)
    local reply def="$2" hint="[y/N]"
    [[ "$def" == y ]] && hint="[Y/n]"
    if [[ ! -t 0 ]]; then [[ "$def" == y ]]; return; fi
    read -r -p "$1 $hint " reply
    reply="${reply:-$def}"
    [[ "$reply" =~ ^[yYsS] ]]
}

# Risoluzione degli sfondi da usare (cartelle di wallpapers/): 1920x1200 se
# un monitor collegato la ha, altrimenti 1920x1080.
detect_wallpaper_res() {
    local modes=""
    for status in /sys/class/drm/card*-*/status; do
        [[ "$(cat "$status" 2>/dev/null)" == connected ]] || continue
        modes+="$(head -n1 "$(dirname "$status")/modes" 2>/dev/null) "
    done
    if [[ "$modes" == *1920x1200* ]]; then echo 1920x1200; else echo 1920x1080; fi
}

wallpaper_res_choices() {
    local d
    for d in "$REPO"/wallpapers/*/; do
        [[ -d "$d" ]] && basename "$d"
    done | paste -sd' '
}

if [[ ! -f "$CONF" ]] || (( RECONF )); then
    section "Configurazione di questo PC ($(hostname))"
    omni=no
    ask_yes_no "Installare OmniPanel su questo PC?" n && omni=yes
    res="$(detect_wallpaper_res)"
    if [[ -t 0 ]]; then
        read -r -p "Risoluzione degli sfondi ($(wallpaper_res_choices)) [$res] " reply
        res="${reply:-$res}"
    fi
    cat > "$CONF" <<EOF
# hypr-gnome — impostazioni di questo PC ($(hostname)). Non versionato.
# Rifai le domande con: ./install.sh --reconfigure

# OmniPanel: yes / no
OMNIPANEL=$omni

# Cartella di wallpapers/ da dare a Hypr Paper: $(wallpaper_res_choices)
WALLPAPER_RES=$res

# Componenti da saltare sempre su questo PC, separati da virgola
# (vedi ./install.sh --list). Esempio: SKIP_ALWAYS=shell-desktop-icons
SKIP_ALWAYS=
EOF
    ok "scritto $CONF"
fi
OMNIPANEL=no; SKIP_ALWAYS=""; WALLPAPER_RES=""
# shellcheck source=/dev/null
source "$CONF"
# local.conf di prima degli sfondi: aggiunge la risoluzione rilevata
if [[ -z "$WALLPAPER_RES" ]]; then
    WALLPAPER_RES="$(detect_wallpaper_res)"
    printf '\n# Cartella di wallpapers/ da dare a Hypr Paper: %s\nWALLPAPER_RES=%s\n' \
        "$(wallpaper_res_choices)" "$WALLPAPER_RES" >> "$CONF"
    ok "local.conf: WALLPAPER_RES=$WALLPAPER_RES (rilevata; cambiala lì se serve)"
fi
[[ -n "$SKIP_ALWAYS" ]] && SKIP="${SKIP:+$SKIP,}$SKIP_ALWAYS"

# ── Utilità ───────────────────────────────────────────────────────────────────
backup_ext() {
    local dest="$EXT_DIR/$1"
    [[ -d "$dest" ]] || return 0
    local tarball="$dest.bak-$STAMP.tar.gz"
    tar -czf "$tarball" -C "$EXT_DIR" "$1" && echo "  backup: $tarball"
}

ENABLE_QUEUE=()
queue_enable() { (( ENABLE )) && ENABLE_QUEUE+=("$1"); return 0; }

enable_now() {
    local uuid="$1"
    command -v gnome-extensions >/dev/null 2>&1 && gnome-extensions enable "$uuid" 2>/dev/null && return 0
    # Su Wayland un'estensione mai vista dalla Shell non si abilita finché non
    # si rientra: la si aggiunge direttamente all'elenco in dconf.
    command -v gsettings >/dev/null 2>&1 || return 1
    python3 - "$uuid" <<'PY' || return 1
import ast, subprocess, sys
uuid = sys.argv[1]
cur = subprocess.run(["gsettings", "get", "org.gnome.shell", "enabled-extensions"],
                     capture_output=True, text=True, check=True).stdout.strip()
lst = ast.literal_eval(cur.removeprefix("@as ")) if cur else []
if uuid not in lst:
    lst.append(uuid)
    subprocess.run(["gsettings", "set", "org.gnome.shell", "enabled-extensions", str(lst)], check=True)
PY
}

patched_args() {
    PATCHED_ARGS=()
    (( FORCE ))  && PATCHED_ARGS+=(--force)
    (( ENABLE )) || PATCHED_ARGS+=(--no-enable)
    return 0
}

find_bun() {
    local b
    for b in "$(command -v bun 2>/dev/null)" "$HOME/.bun/bin/bun" "$HOME/bunx/node_modules/.bin/bun"; do
        [[ -n "$b" && -x "$b" ]] && { echo "$b"; return 0; }
    done
    return 1
}

# Installa bun per l'utente in ~/.bun (niente sudo). Con unzip usa l'installer
# ufficiale (aggiunge anche ~/.bun/bin al PATH della shell); senza, scarica lo
# zip della release ed estrae il binario con python3.
install_bun() {
    if command -v unzip >/dev/null && command -v curl >/dev/null; then
        curl -fsSL https://bun.sh/install | bash >/dev/null 2>&1 && return 0
        warn "installer ufficiale di bun non riuscito, provo con lo zip della release"
    fi
    command -v curl >/dev/null || { err "serve curl per scaricare bun"; return 1; }
    local arch tmp
    case "$(uname -m)" in
        x86_64)        arch=x64; grep -qw avx2 /proc/cpuinfo || arch=x64-baseline ;;
        aarch64|arm64) arch=aarch64 ;;
        *)             err "architettura $(uname -m) non supportata da bun"; return 1 ;;
    esac
    tmp="$(mktemp -d)"
    curl -fsSL -o "$tmp/bun.zip" "https://github.com/oven-sh/bun/releases/latest/download/bun-linux-$arch.zip" \
        || { rm -rf "$tmp"; err "download di bun non riuscito (rete?)"; return 1; }
    mkdir -p "$HOME/.bun/bin"
    python3 - "$tmp/bun.zip" "$HOME/.bun/bin/bun" <<'PYZ' || { rm -rf "$tmp"; return 1; }
import sys, zipfile, shutil, os
src, dest = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(src) as z:
    name = next(n for n in z.namelist() if n.endswith('/bun'))
    with z.open(name) as f, open(dest, 'wb') as out:
        shutil.copyfileobj(f, out)
os.chmod(dest, 0o755)
PYZ
    rm -rf "$tmp"
    echo "  bun installato in $HOME/.bun/bin (aggiungilo al PATH se vuoi usarlo da terminale)"
}

# ── Componenti utente ─────────────────────────────────────────────────────────
do_bms-rwc() {
    local src="$REPO/shell/blur-my-rounded-window-corners"
    local bms="blur-my-shell@aunetx" rwc="rounded-window-corners@fxgn"
    mkdir -p "$EXT_DIR"
    backup_ext "$bms"; backup_ext "$rwc"
    rm -rf "${EXT_DIR:?}/$bms"; mkdir -p "$EXT_DIR/$bms"
    tar -xzf "$src/extensions/$bms.tar.gz" -C "$EXT_DIR/$bms" --strip-components=1 || return 1
    mkdir -p "$EXT_DIR/$rwc"
    tar -xzf "$src/extensions/$rwc.tar.gz" -C "$EXT_DIR/$rwc" --strip-components=1 || return 1
    local fix="$src/patches/RoundedWindowCorners_gnome50_meta_is_wayland.patch"
    if [[ -f "$fix" ]] && ! grep -q "typeof Meta.is_wayland_compositor" "$EXT_DIR/$rwc/manager/utils.js" 2>/dev/null; then
        ( cd "$EXT_DIR/$rwc" && patch -p1 --forward -s < "$fix" ) || warn "patch RWC is_wayland non applicata"
    fi
    glib-compile-schemas "$EXT_DIR/$bms/schemas" 2>/dev/null || true
    [[ -d "$EXT_DIR/$rwc/schemas" ]] && glib-compile-schemas "$EXT_DIR/$rwc/schemas" 2>/dev/null
    if ! command -v dpkg-query >/dev/null || ! dpkg-query -W -f='${Version}' gnome-shell 2>/dev/null | grep -q '+patched'; then
        warn "gnome-shell non sembra patchato: il blur con angoli arrotondati richiede ./install.sh --system"
    fi
    queue_enable "$bms"; queue_enable "$rwc"
}

do_hidetopbar()  { patched_args; bash "$REPO/extensions/hidetopbar-patched/install.sh"  ${PATCHED_ARGS[@]+"${PATCHED_ARGS[@]}"}; }
do_openbar()     { patched_args; bash "$REPO/extensions/openbar-patched/install.sh"     ${PATCHED_ARGS[@]+"${PATCHED_ARGS[@]}"}; }
do_global-menu() { patched_args; bash "$REPO/extensions/global-menu-patched/install.sh" ${PATCHED_ARGS[@]+"${PATCHED_ARGS[@]}"}; }
do_omnipanel() {
    if [[ "$OMNIPANEL" != yes ]]; then
        echo "  OmniPanel disattivata per questo PC (local.conf: OMNIPANEL=$OMNIPANEL)"
        return 2
    fi
    patched_args; bash "$REPO/extensions/omnipanel-patched/install.sh" ${PATCHED_ARGS[@]+"${PATCHED_ARGS[@]}"}
}

simple_ext() {
    # $1 cartella in extensions/, $2 uuid
    backup_ext "$2"
    bash "$REPO/extensions/$1/install.sh" || return 1
    queue_enable "$2"
}
do_hypr-motion()           { simple_ext hypr-motion           hypr-motion@paolo.local; }

# La cartella degli sfondi di Hypr Paper diventa wallpapers/<risoluzione> del
# repo: gli sfondi arrivano con git pull. Il valore di prima viene stampato.
do_wallpapers() {
    local dir="$REPO/wallpapers/$WALLPAPER_RES"
    local schemas="$EXT_DIR/hypr-paper@oprtorino.net/schemas"
    local schema="org.gnome.shell.extensions.hypr-paper"
    if [[ ! -d "$dir" ]]; then
        warn "wallpapers/$WALLPAPER_RES non esiste (scelte: $(wallpaper_res_choices)): correggi WALLPAPER_RES in local.conf"
        return 2
    fi
    if [[ ! -f "$schemas/gschemas.compiled" ]] || ! command -v gsettings >/dev/null; then
        warn "Hypr Paper non installato: cartella degli sfondi non impostata"
        return 2
    fi
    local old
    old="$(gsettings --schemadir "$schemas" get "$schema" wallpaper-dir 2>/dev/null | tr -d "'")"
    if [[ "$old" == "$dir" ]]; then
        echo "  cartella degli sfondi: già $dir"
        return 0
    fi
    gsettings --schemadir "$schemas" set "$schema" wallpaper-dir "$dir" || return 1
    echo "  cartella degli sfondi: $dir (prima: ${old:-predefinita})"
}
do_hypr-paper()            { simple_ext hypr-paper            hypr-paper@oprtorino.net; }
do_menu-switch-animation() { simple_ext menu-switch-animation menu-switch-animation@oprtorino.net; }
do_shell-desktop-icons()   { simple_ext shell-desktop-icons   shell-desktop-icons@oprtorino.net; }

do_gnome-spotlight() {
    local dir="$REPO/extensions/gnome-spotlight" uuid="launchpad-search@mateusseiboth.github.io" bun
    if ! bun="$(find_bun)"; then
        echo "  bun non trovato: lo installo"
        install_bun || { warn "gnome-spotlight saltata: senza bun non si compila"; return 2; }
        bun="$(find_bun)" || { warn "bun installato ma non trovato in ~/.bun/bin"; return 2; }
        echo "  bun $("$bun" --version)"
    fi
    # gli script di package.json richiamano "bun" per nome
    export PATH="$(dirname "$bun"):$PATH"
    command -v msgfmt >/dev/null || warn "msgfmt (gettext) non trovato: la build potrebbe non compilare le traduzioni"
    ( cd "$dir" && "$bun" install --frozen-lockfile >/dev/null ) || { err "bun install fallito (rete?)"; return 1; }
    ( cd "$dir" && "$bun" run build ) || return 1
    backup_ext "$uuid"
    ( cd "$dir" && "$bun" scripts/install.ts ) || return 1
    queue_enable "$uuid"
}

do_isle() {
    local dir="$REPO/extensions/isle"
    local cargo
    cargo="$(command -v cargo 2>/dev/null || true)"
    [[ -z "$cargo" && -x "$HOME/.cargo/bin/cargo" ]] && cargo="$HOME/.cargo/bin/cargo"
    if [[ -z "$cargo" && ! -f "$dir/bin/isled" ]]; then
        warn "cargo non trovato: Isle va compilata. Installa Rust (https://rustup.rs, poi"
        warn "'rustup update') e rilancia: ./install.sh --only isle"
        return 2
    fi
    [[ -n "$cargo" ]] && export PATH="$(dirname "$cargo"):$PATH"
    backup_ext isle@zickrian.github.io
    # L'installer di Isle compila (target/ resta in extensions/isle, ignorato da
    # git), installa programmi, servizi, font ed estensione, e la abilita.
    bash "$dir/install.sh"
}

# Millnautilus gira dal repo: .desktop e servizio D-Bus puntano a apps/millnautilus.
install_from_template() {
    # $1 sorgente, $2 destinazione, $3 cartella dell'app
    local src="$1" dest="$2" app="$3" tmp
    tmp="$(mktemp)"
    sed -e "s|/home/paolo/Documents/projects/millnautilus|$app|g" "$src" > "$tmp"
    if [[ -f "$dest" ]] && ! cmp -s "$tmp" "$dest"; then
        cp -p "$dest" "$dest.bak-hypr-gnome-$STAMP" && echo "  backup: $dest.bak-hypr-gnome-$STAMP"
    fi
    install -Dm644 "$tmp" "$dest" && echo "  $dest"
    rm -f "$tmp"
}

do_millnautilus() {
    local app="$REPO/apps/millnautilus" data="${XDG_DATA_HOME:-$HOME/.local/share}"
    python3 -c 'import gi; gi.require_version("Gtk","4.0"); gi.require_version("Adw","1"); from gi.repository import Gtk, Adw' 2>/dev/null \
        || warn "mancano PyGObject/GTK 4/libadwaita: sudo apt install python3-gi gir1.2-gtk-4.0 gir1.2-adw-1 gvfs-backends"
    install_from_template "$app/millnautilus.desktop" "$data/applications/millnautilus.desktop" "$app" || return 1
    install_from_template "$app/org.freedesktop.FileManager1.service" "$data/dbus-1/services/org.freedesktop.FileManager1.service" "$app" || return 1
    update-desktop-database "$data/applications" 2>/dev/null || true
    if command -v xdg-mime >/dev/null; then
        xdg-mime default millnautilus.desktop inode/directory && echo "  file manager predefinito per le cartelle: millnautilus.desktop"
    fi
}

relink() {
    # $1 link da creare, $2 destinazione nel repo
    local link="$1" target="$2" old="" backup
    if [[ -L "$link" && "$(readlink -f "$link")" == "$(readlink -f "$target")" ]]; then
        echo "  $link → già nel repo"
        return 0
    fi
    if [[ -e "$link" || -L "$link" ]]; then
        backup="$link.bak-hypr-gnome-$STAMP"
        echo "  NOTA: cambio il link del tema GTK $link (il vecchio resta come backup)"
        if [[ -L "$link" ]]; then
            old="$(readlink -f "$link")"
            echo "  $link puntava a ${old:-(link rotto)}"
        fi
        mv "$link" "$backup" || return 1
        [[ -z "$old" ]] && old="$backup"
        echo "  backup: $backup"
        # gtk-3.0/bookmarks non è versionato: portalo nella copia del repo.
        if [[ -f "$old/bookmarks" && ! -e "$target/bookmarks" && -d "$target" ]]; then
            cp -p "$old/bookmarks" "$target/bookmarks" && echo "  copiato bookmarks da $old"
        fi
    fi
    mkdir -p "$(dirname "$link")"
    ln -s "$target" "$link" && echo "  $link → $target"
}

do_theme() {
    local t="$REPO/css/vince_mag-dark-gruvbox"
    relink "$HOME/.themes/vince_mag-dark-gruvbox" "$t"        || return 1
    relink "$HOME/.config/gtk-3.0"               "$t/gtk-3.0" || return 1
    relink "$HOME/.config/gtk-4.0"               "$t/gtk-4.0" || return 1
    accent_file_keep "$t"
}

# hypr-accent.css (gtk-3.0 e gtk-4.0) è versionato col colore predefinito e deve
# esistere (senza, GTK 3 scarta tutto il foglio); Hypr Paper lo riscrive a ogni
# sfondo, quindi git deve ignorarne le modifiche (skip-worktree, locale al clone).
accent_file_keep() {
    local t="$1" rel f
    for v in gtk-3.0 gtk-4.0; do
        rel="css/vince_mag-dark-gruvbox/$v/hypr-accent.css"
        f="$REPO/$rel"
        [[ -f "$f" ]] || git -C "$REPO" checkout -- "$rel" 2>/dev/null \
            || printf '/* Scritto da Hypr Paper: colore d'"'"'accento dello sfondo. */\n@define-color hypr_accent #83a598;\n' > "$f"
        git -C "$REPO" update-index --skip-worktree "$rel" 2>/dev/null || true
    done
}

# Icone Tela-circle (solo il colore nord) e cursori Qogir (vinceliuice): sorgenti
# in ~/.cache/hypr-gnome, aggiornati a ogni esecuzione. Installati solo nel
# sistema (/usr/share/icons), che vedono sia l'utente sia root.
ICON_SRC="${XDG_CACHE_HOME:-$HOME/.cache}/hypr-gnome"
ICON_REPOS=(
    "Tela-circle-icon-theme|https://github.com/vinceliuice/Tela-circle-icon-theme.git|nord"
    "Qogir-icon-theme|https://github.com/vinceliuice/Qogir-icon-theme.git|"
)

fetch_icon_sources() {
    local entry name url
    mkdir -p "$ICON_SRC"
    for entry in "${ICON_REPOS[@]}"; do
        IFS='|' read -r name url _ <<<"$entry"
        if [[ -d "$ICON_SRC/$name/.git" ]]; then
            git -C "$ICON_SRC/$name" pull -q --ff-only || warn "$name: aggiornamento non riuscito, uso la copia che c'è"
        else
            git clone -q --depth 1 "$url" "$ICON_SRC/$name" || { err "$name: download non riuscito (rete?)"; return 1; }
        fi
    done
}

run_icon_installers() {
    # $1: "sudo" per installare nel sistema, "" da utente
    local entry name args
    for entry in "${ICON_REPOS[@]}"; do
        IFS='|' read -r name _ args <<<"$entry"
        echo "  $name ${args:+($args) }${1:+come root}"
        # shellcheck disable=SC2086
        ( cd "$ICON_SRC/$name" && $1 bash ./install.sh $args >/dev/null ) || { err "$name: installazione non riuscita"; return 1; }
    done
}

# Le versioni recenti di Qogir si chiamano Qogir-Ubuntu-Dark (non più
# Qogir-ubuntu-dark) e lo script toglie quelle vecchie: aggiorna il cursore
# di GNOME se puntava al nome vecchio.
fix_qogir_cursor() {
    command -v gsettings >/dev/null || return 0
    local cur new
    cur="$(gsettings get org.gnome.desktop.interface cursor-theme 2>/dev/null | tr -d "'")"
    [[ "$cur" == Qogir* ]] || return 0
    new="$(sed -E 's/-([a-z])/-\u\1/g' <<<"$cur")"
    [[ "$new" == "$cur" ]] && return 0
    if [[ -d "$HOME/.local/share/icons/$new" || -d "/usr/share/icons/$new" ]]; then
        gsettings set org.gnome.desktop.interface cursor-theme "$new" && echo "  cursore di GNOME: $cur → $new"
    fi
}


# ── Componenti di sistema (--system) ──────────────────────────────────────────
do_gnome-shell() { ( cd "$REPO/shell/blur-my-rounded-window-corners" && bash install.sh ); }
do_gdm()         { sudo bash "$REPO/css/gdm-custom/gdm-custom.sh"; }

do_icons() {
    fetch_icon_sources || return 1
    run_icon_installers sudo || return 1
    fix_qogir_cursor
}

# Come relink, ma nella home di root (sudo nautilus, synaptic...).
relink_root() {
    # $1 link da creare (sotto /root), $2 destinazione nel repo
    local link="$1" target="$2" backup
    if sudo test -L "$link" && [[ "$(sudo readlink -f "$link")" == "$(readlink -f "$target")" ]]; then
        echo "  $link → già nel repo"
        return 0
    fi
    if sudo test -e "$link" || sudo test -L "$link"; then
        backup="$link.bak-hypr-gnome-$STAMP"
        echo "  NOTA: cambio il link del tema GTK $link (il vecchio resta come backup)"
        sudo test -L "$link" && echo "  $link puntava a $(sudo readlink -f "$link" || echo '(link rotto)')"
        sudo mv "$link" "$backup" || return 1
        echo "  backup: $backup"
    fi
    sudo mkdir -p "$(dirname "$link")" || return 1
    sudo ln -s "$target" "$link" && echo "  $link → $target"
}

do_theme-root() {
    local t="$REPO/css/vince_mag-dark-gruvbox" root_home
    root_home="$(getent passwd root | cut -d: -f6)"
    root_home="${root_home:-/root}"
    relink_root "$root_home/.themes/vince_mag-dark-gruvbox" "$t"        || return 1
    relink_root "$root_home/.config/gtk-3.0"               "$t/gtk-3.0" || return 1
    relink_root "$root_home/.config/gtk-4.0"               "$t/gtk-4.0" || return 1
}

# ── Esecuzione ────────────────────────────────────────────────────────────────
DONE=(); FAILED=(); SKIPPED=()
run() {
    local c="$1" rc
    section "$c — $(describe "$c")"
    "do_$c"; rc=$?
    case $rc in
        0) DONE+=("$c") ;;
        2) SKIPPED+=("$c") ;;
        *) FAILED+=("$c"); err "$c non installato (codice $rc)" ;;
    esac
}

echo "${BOLD}hypr-gnome${RESET} — $REPO"
echo "PC: $(hostname) · OmniPanel: $OMNIPANEL · system: $( ((SYSTEM)) && echo sì || echo no)"

for c in "${USER_COMPONENTS[@]}"; do wanted "$c" && run "$c"; done
if (( SYSTEM )); then
    for c in "${SYSTEM_COMPONENTS[@]}"; do wanted "$c" && run "$c"; done
fi

if (( ${#ENABLE_QUEUE[@]} )); then
    section "Abilitazione estensioni"
    for uuid in "${ENABLE_QUEUE[@]}"; do
        if enable_now "$uuid"; then ok "$uuid"; else warn "abilita a mano dopo il login: gnome-extensions enable $uuid"; fi
    done
fi

section "Riepilogo"
(( ${#DONE[@]} ))    && ok   "installati: ${DONE[*]}"
(( ${#SKIPPED[@]} )) && warn "saltati: ${SKIPPED[*]}"
(( ${#FAILED[@]} ))  && err  "falliti: ${FAILED[*]}"
(( SYSTEM )) || echo "gnome-shell patchato e GDM: ./install.sh --system"
echo "${BOLD}${YELLOW}► Fai logout/login per caricare le estensioni aggiornate.${RESET}"
(( ${#FAILED[@]} == 0 ))
