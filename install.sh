#!/usr/bin/env bash
#
# Install this patched build of OmniPanel into the current user's GNOME Shell
# extension directory.
#
#   ./install.sh              install, refusing to overwrite an unexpected tree
#   ./install.sh --force      install anyway
#   ./install.sh --dry-run    show what would be copied and change nothing
#   ./install.sh --no-enable  install the files but leave the extension alone
#
set -euo pipefail

UUID="omnipanel@christian"
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="${HOME}/.local/share/gnome-shell/extensions/${UUID}"

# Files that belong to the repository, not to the extension.
# Note that .gitignore is not in this list, unlike in hidetopbar-patched: here
# it comes from upstream and is part of what the extension ships.
REPO_ONLY=(".git" "README.md" "install.sh" "pull-installed.sh")

FORCE=0
DRY_RUN=0
ENABLE=1

usage() {
    sed -n '3,10p' "${BASH_SOURCE[0]}" | sed 's/^# \?//'
}

while (( $# )); do
    case "$1" in
        --force)     FORCE=1 ;;
        --dry-run)   DRY_RUN=1 ;;
        --no-enable) ENABLE=0 ;;
        -h|--help)   usage; exit 0 ;;
        *) echo "unknown option: $1" >&2; echo >&2; usage >&2; exit 2 ;;
    esac
    shift
done

is_repo_only() {
    local name="$1"
    for excluded in "${REPO_ONLY[@]}"; do
        [[ "$name" == "$excluded" ]] && return 0
    done
    return 1
}

if [[ ! -r "${SRC}/metadata.json" ]]; then
    echo "error: ${SRC} does not look like the extension source" >&2
    exit 1
fi

# OmniPanel's metadata.json carries no "version" field, so unlike Hide Top Bar
# there is no number to compare and no way to spot a downgrade that way. What
# can be checked instead is whether the installed tree is still the one this
# repository last put there. If it is not, either you edited it in place and
# are about to lose those edits, or extensions.gnome.org pushed an update this
# repository has not caught up with. Both are worth hearing about first.
unexpected=()
if [[ -d "$DEST" ]]; then
    while IFS= read -r -d '' path; do
        rel="${path#"${DEST}"/}"
        if [[ "${rel%%/*}" == "$rel" ]] && is_repo_only "$rel"; then
            continue
        fi
        if [[ ! -e "${SRC}/${rel}" ]]; then
            unexpected+=("only installed: ${rel}")
        elif ! cmp -s "$path" "${SRC}/${rel}"; then
            unexpected+=("differs:        ${rel}")
        fi
    done < <(find "$DEST" -type f -print0)
fi

if (( ${#unexpected[@]} )) && (( FORCE == 0 )) && (( DRY_RUN == 0 )); then
    echo "error: the installed tree is not what this repository would install:" >&2
    printf '  %s\n' "${unexpected[@]}" >&2
    cat >&2 <<'MESSAGE'

If OmniPanel was updated from extensions.gnome.org, reconcile before
overwriting it:

  ./pull-installed.sh    # copy the installed tree in here, then git diff

If you edited the installed copy by hand and want to keep those edits, that
same script brings them in so you can commit them. To overwrite regardless:

  ./install.sh --force
MESSAGE
    exit 1
fi

if (( ${#unexpected[@]} )); then
    echo "installed tree differs from this repository:"
    printf '  %s\n' "${unexpected[@]}"
    echo
fi

echo "source:    ${SRC}"
echo "installed: ${DEST}"
echo

if (( DRY_RUN )); then
    echo "would copy:"
fi

mkdir -p "$DEST"
shopt -s nullglob dotglob
for entry in "${SRC}"/*; do
    name="$(basename "$entry")"
    is_repo_only "$name" && continue
    if (( DRY_RUN )); then
        echo "  $name"
    else
        rm -rf "${DEST:?}/${name}"
        cp -a "$entry" "${DEST}/"
    fi
done
shopt -u nullglob dotglob

if (( DRY_RUN )); then
    echo
    echo "(dry run: nothing was changed)"
    exit 0
fi

if command -v glib-compile-schemas >/dev/null 2>&1 \
   && [[ -d "${DEST}/schemas" ]]; then
    glib-compile-schemas "${DEST}/schemas"
    echo "recompiled GSettings schemas"
fi

# Enabling is what turns "files on disk" into "extension running", and it is
# the step people forget. Failure here is not fatal: there may be no GNOME
# session on this machine, or the shell may not have noticed the directory yet.
if (( ENABLE )) && command -v gnome-extensions >/dev/null 2>&1; then
    if gnome-extensions list --enabled 2>/dev/null | grep -qx "$UUID"; then
        echo "already enabled"
    elif gnome-extensions enable "$UUID" 2>/dev/null; then
        echo "enabled ${UUID}"
    else
        echo "could not enable it automatically. After reloading, run:"
        echo "  gnome-extensions enable ${UUID}"
    fi
fi

cat <<'MESSAGE'

Restarting is the one step that cannot be automated: GNOME Shell 45+ imports
extension.js as an ES module and keeps it in the module cache, so disabling and
re-enabling the extension does not re-read changed files. On X11 press Alt+F2
and type r; on Wayland log out and back in.
MESSAGE
