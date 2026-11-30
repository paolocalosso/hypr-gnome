#!/usr/bin/env bash
#
# Install this patched build of Open Bar into the current user's GNOME Shell
# extension directory.
#
# The script works both ways round: run from a checkout it installs the tree
# it sits in, and run on its own (piped into a shell, with no checkout
# anywhere) it fetches the repository into a temporary directory first and
# installs that. See usage() below for the options.
#
set -euo pipefail

UUID="openbar@neuromorph"
DEST="${HOME}/.local/share/gnome-shell/extensions/${UUID}"

# Where to fetch from when there is no checkout to install from.
REPO="${OPENBAR_REPO:-paolocalosso/openbar-patched}"
REF="${OPENBAR_REF:-main}"

# Files that belong to the repository, not to the extension. Upstream ships
# no .gitignore, so ours is repository-only too.
REPO_ONLY=(".git" ".gitignore" "README.md" "install.sh" "pull-installed.sh")

# Build artefacts, as paths relative to the extension root. These are excluded
# from the "is the installed tree the one we produced?" check below: this
# script regenerates them, upstream's own .gitignore keeps them out of git, and
# glib-compile-schemas does not produce byte-identical output across glib
# versions anyway, so comparing them would report a difference on every run.
GENERATED=("schemas/gschemas.compiled")

FORCE=0
DRY_RUN=0
ENABLE=1

usage() {
    cat <<EOF
Install the patched Open Bar into
  ${DEST}

From a checkout:

  ./install.sh

With no checkout, in one command — the repository is private, so this needs
GitHub credentials (gh logged in, or an ssh key, or a git credential helper):

  gh api repos/${REPO}/contents/install.sh -H "Accept: application/vnd.github.raw" | bash

If the repository is public, this works with nothing but curl:

  curl -fsSL https://raw.githubusercontent.com/${REPO}/main/install.sh | bash

Options:
  --force        install even though the installed tree is not the one this
                 repository last produced
  --dry-run      show what would be copied and change nothing
  --no-enable    do not enable the extension afterwards
  --ref REF      branch, tag or commit to fetch (default: ${REF})
  --repo OWNER/NAME
                 repository to fetch from (default: ${REPO})
  -h, --help     this text

--ref and --repo only matter when the script has to fetch the source, i.e.
when it is not being run from a checkout. OPENBAR_REF and OPENBAR_REPO set
the same two values from the environment, which is how you pass them through a
pipe:

  ... | OPENBAR_REF=some-branch bash
EOF
}

while (( $# )); do
    case "$1" in
        --force)     FORCE=1 ;;
        --dry-run)   DRY_RUN=1 ;;
        --no-enable) ENABLE=0 ;;
        --ref)       REF="${2:?--ref needs a value}"; shift ;;
        --ref=*)     REF="${1#*=}" ;;
        --repo)      REPO="${2:?--repo needs a value}"; shift ;;
        --repo=*)    REPO="${1#*=}" ;;
        -h|--help)   usage; exit 0 ;;
        *) echo "unknown option: $1" >&2; echo >&2; usage >&2; exit 2 ;;
    esac
    shift
done

is_repo_only() {
    local name="$1" excluded
    for excluded in "${REPO_ONLY[@]}"; do
        [[ "$name" == "$excluded" ]] && return 0
    done
    return 1
}

is_generated() {
    local rel="$1" artefact
    for artefact in "${GENERATED[@]}"; do
        [[ "$rel" == "$artefact" ]] && return 0
    done
    return 1
}

# Fetching the source, best method first. Each of these prints nothing on
# success beyond its own progress line, and returns non-zero if it could not
# produce a tree in $1. While the repository is private only the authenticated
# methods can work; the anonymous tarball is last so that it starts working by
# itself if the repository is ever made public, and for public forks.

fetch_git() {
    # $1 destination, $2 clone url. Uses whatever credentials git already has
    # — a helper, a token in ~/.git-credentials, an ssh agent. Prompting is
    # disabled so a machine without credentials fails fast instead of hanging
    # on a username prompt with no terminal to type into.
    local dest="$1" url="$2"
    command -v git >/dev/null 2>&1 || return 1

    GIT_TERMINAL_PROMPT=0 \
        git clone --quiet --depth 1 --branch "$REF" "$url" "$dest" 2>/dev/null \
        && return 0

    # --branch does not take a commit sha; retry the long way for those.
    rm -rf "$dest"
    GIT_TERMINAL_PROMPT=0 git clone --quiet "$url" "$dest" 2>/dev/null \
        && git -C "$dest" checkout --quiet "$REF" 2>/dev/null \
        && return 0

    rm -rf "$dest"
    return 1
}

fetch_gh() {
    # gh carries its own auth, so this reaches a private repository even when
    # git on this machine has no credentials configured.
    local dest="$1"
    command -v gh >/dev/null 2>&1 || return 1
    gh api "repos/${REPO}/tarball/${REF}" 2>/dev/null \
        | tar -xz --strip-components=1 -C "$dest" 2>/dev/null
}

fetch_tarball() {
    # Public repositories only: no credentials are sent.
    local dest="$1"
    local url="https://github.com/${REPO}/archive/${REF}.tar.gz"
    if command -v curl >/dev/null 2>&1; then
        curl -fsSL "$url" 2>/dev/null \
            | tar -xz --strip-components=1 -C "$dest" 2>/dev/null
    elif command -v wget >/dev/null 2>&1; then
        wget -qO- "$url" 2>/dev/null \
            | tar -xz --strip-components=1 -C "$dest" 2>/dev/null
    else
        return 1
    fi
}

# Fetches the repository into a temporary directory and hands over to the copy
# of this script that comes with it. Never returns.
bootstrap() {
    local tmp status=0 method
    local args=()

    if (( FORCE ));    then args+=(--force);     fi
    if (( DRY_RUN ));  then args+=(--dry-run);   fi
    if (( ! ENABLE )); then args+=(--no-enable); fi

    command -v tar >/dev/null 2>&1 \
        || { echo "error: tar is required" >&2; exit 1; }

    tmp="$(mktemp -d "${TMPDIR:-/tmp}/openbar-XXXXXX")"
    trap 'rm -rf "$tmp"' EXIT

    echo "no checkout here, fetching ${REPO}@${REF}"
    for method in git-https git-ssh gh tarball; do
        rm -rf "${tmp}/src"
        case "$method" in
            git-https) fetch_git "${tmp}/src" \
                           "${OPENBAR_GIT_URL:-https://github.com/${REPO}.git}" ;;
            git-ssh)   fetch_git "${tmp}/src" "git@github.com:${REPO}.git" ;;
            gh)        mkdir -p "${tmp}/src"; fetch_gh  "${tmp}/src" ;;
            tarball)   mkdir -p "${tmp}/src"; fetch_tarball "${tmp}/src" ;;
        esac || continue

        if [[ -r "${tmp}/src/metadata.json" ]]; then
            echo "fetched via ${method}"
            break
        fi
    done

    if [[ ! -r "${tmp}/src/metadata.json" ]]; then
        cat >&2 <<EOF
error: could not fetch ${REPO}@${REF} by any method
       (git over https, git over ssh, gh, plain download).

A private repository cannot be downloaded anonymously. Give this machine
one of:

  gh auth login                     # then re-run this command
  an ssh key on the GitHub account  # git@github.com:${REPO}.git
  a git credential helper with a token that can read the repository

Or clone it yourself and run the script from there:

  git clone https://github.com/${REPO}.git
  ./${REPO##*/}/install.sh

If neither works, check that the branch or tag "${REF}" exists.
EOF
        exit 1
    fi

    # OPENBAR_NO_BOOTSTRAP is a loop guard: the fetched script has a tree to
    # install, so it must never come back here.
    OPENBAR_NO_BOOTSTRAP=1 \
        bash "${tmp}/src/install.sh" ${args[@]+"${args[@]}"} </dev/null \
        || status=$?
    exit $status
}

# Enabling is what turns "files on disk" into "extension running", and it is
# the step people forget. If it was already enabled, cycle it: that is the
# reload step the message at the end would otherwise ask for by hand.
# Failure here is not fatal — there may be no GNOME session on this machine
# yet, or the shell may not have noticed the new directory.
enable_extension() {
    command -v gnome-extensions >/dev/null 2>&1 || return 0

    if gnome-extensions list --enabled 2>/dev/null | grep -qx "$UUID"; then
        if gnome-extensions disable "$UUID" 2>/dev/null \
           && gnome-extensions enable "$UUID" 2>/dev/null; then
            echo "was enabled already; disabled and re-enabled it"
        else
            echo "already enabled"
        fi
        return 0
    fi

    if gnome-extensions enable "$UUID" 2>/dev/null; then
        echo "enabled ${UUID}"
    else
        echo "could not enable it automatically. After reloading, run:"
        echo "  gnome-extensions enable ${UUID}"
    fi
}

# Where is the source? Piped through a shell there is no script file, and
# ${BASH_SOURCE[0]} is the shell's own name.
self="${BASH_SOURCE[0]:-}"
if [[ -n "$self" && -f "$self" ]]; then
    SRC="$(cd "$(dirname "$self")" && pwd)"
else
    SRC=""
fi

FETCHED=0
if [[ -z "$SRC" || ! -r "${SRC}/metadata.json" ]]; then
    if [[ -n "${OPENBAR_NO_BOOTSTRAP:-}" ]]; then
        echo "error: ${SRC:-.} does not look like the extension source" >&2
        exit 1
    fi
    bootstrap
fi
[[ -n "${OPENBAR_NO_BOOTSTRAP:-}" ]] && FETCHED=1

echo "source:    ${SRC}"
echo "installed: ${DEST}"

# metadata.json says version 99 here, to keep extensions.gnome.org away, so the
# version number tells nothing about what is installed. What can be checked
# instead is whether the installed tree is still the one this repository last
# put there. If it is not, either it was edited in place and
# those edits are about to be lost, or extensions.gnome.org pushed an update
# this repository has not caught up with. Both are worth hearing about first.
unexpected=()
if [[ -d "$DEST" ]]; then
    while IFS= read -r -d '' path; do
        rel="${path#"${DEST}"/}"
        if [[ "${rel%%/*}" == "$rel" ]] && is_repo_only "$rel"; then
            continue
        fi
        is_generated "$rel" && continue
        if [[ ! -e "${SRC}/${rel}" ]]; then
            unexpected+=("only installed: ${rel}")
        elif ! cmp -s "$path" "${SRC}/${rel}"; then
            unexpected+=("differs:        ${rel}")
        fi
    done < <(find "$DEST" -type f -print0)
fi

if (( ${#unexpected[@]} )); then
    echo
    echo "the installed tree is not what this repository would install:"
    printf '  %s\n' "${unexpected[@]}"
fi

if (( ${#unexpected[@]} )) && (( FORCE == 0 )) && (( DRY_RUN == 0 )); then
    if (( FETCHED )); then
        cat >&2 <<EOF

Installing now would throw those differences away. This run has no checkout to
reconcile them in, so clone the repository and do it there:

  git clone https://github.com/${REPO}.git
  cd ${REPO##*/} && ./pull-installed.sh && git diff

Use --force to install anyway.
EOF
    else
        cat >&2 <<'MESSAGE'

Installing now would throw those differences away. To reconcile them:

  ./pull-installed.sh    # copy the installed tree in here, then git diff

Use --force to install anyway.
MESSAGE
    fi
    exit 1
fi

if (( DRY_RUN )); then
    echo
    echo "--dry-run: would copy these into ${DEST}"
    shopt -s nullglob dotglob
    for entry in "${SRC}"/*; do
        name="$(basename "$entry")"
        is_repo_only "$name" && continue
        echo "  $name"
    done
    shopt -u nullglob dotglob
    echo
    echo "(dry run: nothing was changed)"
    exit 0
fi

# Keep a copy of what is installed now, next to it, before overwriting it:
# going back is then one tar command (the path is printed below).
if [[ -d "$DEST" ]]; then
    backup="${DEST}.bak-$(date +%Y%m%d-%H%M%S).tar.gz"
    tar -czf "$backup" -C "$(dirname "$DEST")" "$(basename "$DEST")"
    echo "backup of the installed tree: ${backup}"
    echo "  to go back: rm -rf ${DEST} && tar -xzf ${backup} -C $(dirname "$DEST")"
fi

mkdir -p "$DEST"

if command -v rsync >/dev/null 2>&1; then
    excludes=()
    for excluded in "${REPO_ONLY[@]}"; do
        excludes+=(--exclude "$excluded")
    done
    rsync -a --delete "${excludes[@]}" "${SRC}/" "${DEST}/"
else
    shopt -s nullglob dotglob
    for entry in "${SRC}"/*; do
        name="$(basename "$entry")"
        is_repo_only "$name" && continue
        rm -rf "${DEST:?}/${name}"
        cp -a "$entry" "${DEST}/"
    done
    shopt -u nullglob dotglob
fi

# The .compiled file is what GNOME actually reads; regenerate it so it can
# never drift from the .gschema.xml next to it.
if [[ -d "${DEST}/schemas" ]] \
   && command -v glib-compile-schemas >/dev/null 2>&1; then
    glib-compile-schemas "${DEST}/schemas"
    echo "recompiled GSettings schemas"
fi

echo "installed into ${DEST}"

if (( ENABLE )); then
    enable_extension
fi

echo
# GNOME Shell 45+ loads extension.js as an ES module and keeps it in the
# module cache, so re-enabling an extension does not re-read changed files.
# Only a shell restart does.
echo "The shell caches extension code, so restart it to pick the new files up:"
if [[ "${XDG_SESSION_TYPE:-}" == "wayland" ]]; then
    echo "  log out and back in  (Wayland cannot restart the shell in place)"
else
    echo "  Alt+F2, then type: r"
fi
