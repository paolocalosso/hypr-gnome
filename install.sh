#!/usr/bin/env bash
#
# Install this patched build of Hide Top Bar into the current user's GNOME
# Shell extension directory.
#
#   ./install.sh            install, refusing to downgrade a newer upstream
#   ./install.sh --force    install anyway
#   ./install.sh --dry-run  show what would be copied and change nothing
#
set -euo pipefail

UUID="hidetopbar@mathieu.bidon.ca"
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="${HOME}/.local/share/gnome-shell/extensions/${UUID}"

# Files that belong to the repository, not to the extension.
REPO_ONLY=(".git" ".gitignore" "README.md" "install.sh" "pull-installed.sh")

FORCE=0
DRY_RUN=0
for arg in "$@"; do
    case "$arg" in
        --force)   FORCE=1 ;;
        --dry-run) DRY_RUN=1 ;;
        -h|--help) sed -n '3,9p' "${BASH_SOURCE[0]}" | sed 's/^# \?//'; exit 0 ;;
        *) echo "unknown option: $arg" >&2; exit 2 ;;
    esac
done

is_repo_only() {
    local name="$1" excluded
    for excluded in "${REPO_ONLY[@]}"; do
        [[ "$name" == "$excluded" ]] && return 0
    done
    return 1
}

read_version() {
    # Prints the "version" field of a metadata.json, or nothing.
    local file="$1"
    [[ -r "$file" ]] || return 0
    sed -n 's/.*"version"[[:space:]]*:[[:space:]]*\([0-9]\+\).*/\1/p' "$file" \
        | head -n1
}

if [[ ! -r "${SRC}/metadata.json" ]]; then
    echo "error: ${SRC} does not look like the extension source" >&2
    exit 1
fi

repo_version="$(read_version "${SRC}/metadata.json")"
installed_version="$(read_version "${DEST}/metadata.json")"

echo "repo:      version ${repo_version:-?}  (${SRC})"
echo "installed: version ${installed_version:-none}  (${DEST})"

# Guard against silently reverting a genuine upstream update.
if [[ -n "$installed_version" && -n "$repo_version" ]] \
   && (( installed_version > repo_version )) && (( FORCE == 0 )); then
    cat >&2 <<EOF

The installed extension (v${installed_version}) is newer than this repo
(v${repo_version}). GNOME has updated it since you last synced.

Installing now would throw that update away. Recommended instead:

    ./pull-installed.sh     # copy the new upstream files into the repo
    git diff                # see what upstream actually changed,
                            # then reconcile it with the local patches

Use ./install.sh --force to install anyway.
EOF
    exit 1
fi

if (( DRY_RUN )); then
    echo
    echo "--dry-run: would copy these into ${DEST}"
    for entry in "${SRC}"/* "${SRC}"/.[!.]*; do
        [[ -e "$entry" ]] || continue
        name="$(basename "$entry")"
        is_repo_only "$name" && continue
        echo "  $name"
    done
    exit 0
fi

mkdir -p "$DEST"

if command -v rsync >/dev/null 2>&1; then
    excludes=()
    for excluded in "${REPO_ONLY[@]}"; do
        excludes+=(--exclude "$excluded")
    done
    rsync -a --delete "${excludes[@]}" "${SRC}/" "${DEST}/"
else
    for entry in "${SRC}"/* "${SRC}"/.[!.]*; do
        [[ -e "$entry" ]] || continue
        name="$(basename "$entry")"
        is_repo_only "$name" && continue
        cp -a "$entry" "${DEST}/"
    done
fi

# The .compiled file is what GNOME actually reads; regenerate it so it can
# never drift from the .gschema.xml next to it.
if [[ -d "${DEST}/schemas" ]] \
   && command -v glib-compile-schemas >/dev/null 2>&1; then
    glib-compile-schemas "${DEST}/schemas"
    echo "recompiled GSettings schemas"
fi

echo "installed into ${DEST}"
echo
echo "Now reload the extension:"
if [[ "${XDG_SESSION_TYPE:-}" == "wayland" ]]; then
    echo "  gnome-extensions disable ${UUID} && gnome-extensions enable ${UUID}"
    echo "  (or log out and back in, if the panel misbehaves)"
else
    echo "  Alt+F2, then type: r"
fi
