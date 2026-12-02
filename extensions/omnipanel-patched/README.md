# OmniPanel, patched

A local build of [OmniPanel](https://github.com/cwittenberg/omnipanel), the
GNOME Shell extension that shows the top bar on every monitor, with two patch
sets on top. It exists so that those patches are visible and survive an
update, instead of living undocumented in
`~/.local/share/gnome-shell/extensions/omnipanel@christian` until something
overwrites them.

## The base commit

The first commit is upstream `25623ca` (3 June 2026), imported byte for byte.
That is not upstream's tip — its `main` was at `c9918cd` when this repository
was created, and by then it had diverged considerably, adding
`layout_algorithms.js`, `lifecycle.js`, `quick_tiler.js`,
`transform_wayland.js` and `window_manager_adapter.js` and rewriting most of
the rest. `25623ca` is the version that was actually installed and the version
the patches were written against, so it is the honest base. Reconciling with a
newer upstream is a real merge, not a fast-forward.

## The patches

`f1a4592` — **theming and Lilypad.** The secondary panels were built with a
hard-coded height and a fixed `solid` style class, so any extension that themes
the top bar reached the primary monitor only. They now mirror `Main.panel`'s
style and pseudo classes, use the real panel's box names (`#panelLeft` and
friends) so CSS selectors match, let the theme set their height, and sit in a
`#panelBox` wrapper that absorbs CSS margins on `#panel`. Separately, Lilypad
reads `Main.panel._rightBox` directly to group tray indicators; once OmniPanel
has moved those indicators to a secondary panel that box is empty, so Lilypad
only ever worked on the primary monitor. Its `getOrder()`/`arrange()` are
wrapped so that, for the duration of those synchronous calls, `_rightBox`
points at the box that currently hosts Lilypad's own indicator. Lilypad itself
is untouched and survives reinstalls.

`cd6243e` — **autohide, and ArcMenu.** Two separate bugs on a multi-monitor
setup.

The bars on non-primary monitors never autohid. Hide Top Bar only manages
`Main.layoutManager.panelBox`: its `PanelVisibilityManager` is constructed once
with `primaryIndex`, so the panels OmniPanel creates for the other monitors are
actors it has never heard of. The only thing that touched their visibility was
the active-monitor opacity logic in `_moveBoxes`, which is what made them look
like they followed the mouse. `secondary_panel_autohide.js` gives each of them
the behaviour Hide Top Bar gives the primary one — pressure barrier, slide,
per-monitor intellihide, menus and pointer holding the bar up,
`show-in-overview`, `mouse-sensitive-fullscreen-window`, `affectsStruts: false`
— driven by Hide Top Bar's own GSettings so the two cannot disagree. It is
inert unless Hide Top Bar is installed and enabled, and hands the chrome
registration back exactly as OmniPanel had it when it stands down. Hide Top
Bar's keyboard shortcut is not mirrored, because the keybinding cannot be
registered twice.

Two details in there are deliberate and easy to undo by accident. The bar
slides by translating the panel *inside* its box, with the box clipping to its
own allocation; moving the box, as Hide Top Bar does with the primary
`panelBox`, would drag the bar onto whatever monitor sits directly above. And
where a monitor's top edge is shared with another monitor, a pressure barrier
would make the pointer stick at every crossing, so the reveal falls back to a
250 ms dwell on the top row.

ArcMenu closing by itself was not about hiding at all. `_runMovementLogic`
reparents the indicator actors whenever the active monitor changes, and
reparenting the source actor of an open popup closes it — the pointer straying
across a monitor edge, including onto a menu wide enough to reach past it, was
enough. The move is now deferred while a top bar menu is open.

**GNOME Shell 51.** Two removals stopped the extension from loading.
`ui/pointerWatcher.js` is gone, and `secondary_panel_autohide.js` imported it
at module level; it is now vendored as `pointerWatcher.js` (a verbatim copy of
the 50.6 file, same API, built on `global.get_pointer()` and the core idle
monitor, both still present in 51). And St widgets lost the `vertical`
property, deprecated since 48, so every `new St.BoxLayout({vertical: ...})`
threw; `st_compat.js` provides `boxOrientation()`, which yields `orientation`
on 48+ and `vertical` on 46/47, and the 14 call sites in `panel_mover.js`,
`stack_manager.js`, `tiling_manager.js` and `zone_designer.js` spread it in.
Mutter 51 also removed `Meta.Window.get_maximized()` (now
`get_maximize_flags()`) and the flags argument of `maximize()`/`unmaximize()`
(single axes go through `set_maximize_flags()`/`set_unmaximize_flags()`);
`meta_compat.js` wraps both generations, and the call sites in
`layout_definitions.js`, `layout_storage.js` and `tiling_manager.js` use it.
`metadata.json` declares `"51"`. Signal-based event handlers
(`button-press-event` and friends) are deprecated in 51 but still work, so they
are left as they are for now.

**First and last indicator of each box** (gnome-51 branch). St gives
`:first-child`/`:last-child` in a deferred update and each box remembers whom
it gave them to; when an indicator moves to another panel, the source box's
late update can strip the class from it after the destination has set it.
Themes that round the ends of a group with those classes (Open Bar's
Trilands) then drew a moved indicator with the wrong corners. After every
move `_moveBoxes` sets both classes again from what is visible in each box,
60 ms and 400 ms later.

## Installing

On a machine with a checkout:

    ./install.sh

On a machine without one, in a single command — `install.sh` notices that it
is not running from a checkout, fetches the repository into a temporary
directory and installs that:

    gh api repos/paolocalosso/omnipanel-patched/contents/install.sh \
        -H "Accept: application/vnd.github.raw" | bash

This repository is **private**, so both halves of that command need GitHub
credentials: `gh` to read the script, and — for the fetch step — `gh`, an ssh
key on the account, or a git credential helper holding a token. The script
tries git over https, git over ssh, `gh`, and finally an anonymous tarball
download, in that order, and says which one worked. If you ever make the
repository public, the usual form starts working with nothing but curl:

    curl -fsSL https://raw.githubusercontent.com/paolocalosso/omnipanel-patched/main/install.sh | bash

Either way the script copies everything except this repository's own files into
`~/.local/share/gnome-shell/extensions/omnipanel@christian`, recompiles the
GSettings schemas, enables the extension and prints how to restart the shell.

    --dry-run      show what would be copied and change nothing
    --force        install over an installed tree that does not match this one
    --no-enable    install the files but leave the extension alone
    --ref REF      fetch a branch, tag or commit other than main
    --repo O/N     fetch from a fork

`--ref` and `--repo` only apply to the fetching form, and through a pipe there
is no argv to put them on, so pass them in the environment instead:

    ... | OMNIPANEL_REF=some-branch bash

Unlike Hide Top Bar, OmniPanel's `metadata.json` has no `version` field, so
there is no number to compare and no way to detect a downgrade that way.
Instead `install.sh` refuses to run when the installed tree is not the one this
repository last produced — which catches both an upstream update and edits made
directly in the installed copy. When that happens on a machine reached through
the one-command form, there is no checkout to reconcile in, so the message
tells you to clone first.

Restarting is the one step that cannot be automated: GNOME Shell 45+ imports
`extension.js` as an ES module and caches it, so disabling and re-enabling the
extension does not re-read changed files. On X11 press `Alt+F2` and type `r`;
on Wayland log out and back in.

## After GNOME updates the extension

    ./pull-installed.sh

Copies the installed tree back in here without committing anything, so
`git diff` reads as "what upstream changed on top of what I had". Keep what you
want, drop what you do not, commit, then `./install.sh`.

`secondary_panel_autohide.js` is ours alone and upstream will never ship it, so
it should come through untouched. What normally needs re-applying is
`panel_mover.js`; `git show f1a4592` and `git show cd6243e` are the two patch
sets.

## Related

`../hidetopbar-patched` is the same arrangement for Hide Top Bar. The two
extensions interact: the autohide patch here reads Hide Top Bar's GSettings and
does nothing at all when that extension is disabled.
