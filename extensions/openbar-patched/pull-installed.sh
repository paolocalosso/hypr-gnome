#!/usr/bin/env bash
#
# Copy the currently installed extension back into this repository, so that a
# new upstream release can be inspected and reconciled with the local patches.
#
# This only touches the working tree. It commits nothing and resolves nothing:
# after running it, `git diff` is exactly "what upstream changed on top of what
# I had". You decide what to keep.
#
set -euo pipefail

UUID="openbar@neuromorph"
SRC="${HOME}/.local/share/gnome-shell/extensions/${UUID}"
DEST="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Files that belong to the repository, not to the extension.
REPO_ONLY=(".git" ".gitignore" "README.md" "install.sh" "pull-installed.sh")

if [[ ! -r "${SRC}/metadata.json" ]]; then
    echo "error: no extension installed at ${SRC}" >&2
    exit 1
fi

if git -C "$DEST" rev-parse --git-dir >/dev/null 2>&1; then
    if ! git -C "$DEST" diff --quiet || ! git -C "$DEST" diff --cached --quiet
    then
        echo "error: working tree has uncommitted changes." >&2
        echo "       Commit or stash them first, otherwise you will not be" >&2
        echo "       able to tell your edits from upstream's." >&2
        exit 1
    fi
fi

if command -v rsync >/dev/null 2>&1; then
    excludes=()
    for excluded in "${REPO_ONLY[@]}"; do
        excludes+=(--exclude "$excluded")
    done
    rsync -a --delete --exclude '*.bak*' "${excludes[@]}" "${SRC}/" "${DEST}/"
else
    for entry in "${SRC}"/*; do
        [[ -e "$entry" ]] || continue
        cp -a "$entry" "${DEST}/"
    done
fi

echo "copied ${SRC} -> ${DEST}"
echo
if git -C "$DEST" rev-parse --git-dir >/dev/null 2>&1; then
    git -C "$DEST" status --short
    cat <<'MESSAGE'

What the diff means: anything shown is the installed version replacing yours.
A file that reverted to upstream is a patch you are about to lose.

  git diff                          # inspect
  git checkout -- <file>            # keep your patched version of that file
  git add -A && git commit          # accept upstream, then re-apply the fixes

The local patches, to re-apply by hand or cherry-pick (git log for the list):
the menu border width and date menu guards, the Trilands merge and background
hover, the Trilands per-zone corner radius, and the metadata (shell 50/51,
version 99). The files that carry them are extension.js, stylesheets.js,
prefs.js, the gschema and metadata.json.

Once the tree is how you want it: ./install.sh
MESSAGE
fi
