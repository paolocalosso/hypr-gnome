# hidetopbar-patched

A local, patched build of the GNOME Shell extension
[Hide Top Bar](https://gitlab.gnome.org/tuxor1337/hidetopbar) (`hidetopbar@mathieu.bidon.ca`).

It exists because three bugs in the "show panel when mouse approaches" mode
made the extension unpleasant to use, and because an automatic update from
extensions.gnome.org overwrites the extension directory and silently brings
those bugs back. This repository keeps the fixes reproducible.

## What is fixed

**ArcMenu closed itself.** Clicking ArcMenu and then moving the pointer down
into the menu hid the panel, which closed the menu with it. The extension only
consulted `Main.panel.menuManager.activeMenu`, but ArcMenu creates its button
as `PanelMenu.Button(0.5, null, true)`, so `button.menu` is `null` and its real
popup is registered with a private `PopupMenuManager` that the panel's manager
never sees. Detection now also inspects each panel button's own
`menuManager.activeMenu`, `arcMenu` and `arcMenuContextMenu`.

**The panel flickered away with a maximized window.** It appeared and hid again
within a fraction of a second, with the pointer standing still. Showing the
panel makes intellihide recompute the window overlap, and the resulting
`status-changed` called `hide()` without checking where the pointer was.
`hide()` now refuses its "soft" triggers while the pointer is on the panel or a
panel menu is open, and arms the pointer watch so the panel still hides the
moment the pointer really leaves.

**The panel flickered away over a fullscreen window.** Two causes, neither of
them a `hide()` call. LayoutManager's `trackFullscreen` forces
`PanelBox.visible = false` on every restack while a fullscreen window is up;
and Mutter unredirects the fullscreen window, so anything drawn above it stops
being painted at all. The panel is now registered with `trackFullscreen: false`
— this extension owns its own visibility, and the "don't show over fullscreen
windows" preference is enforced in the pressure barrier handler and on
`in-fullscreen-changed` instead — a `notify::visible` watchdog restores the
actor if something else hides it, and `disable_unredirect()` is held for as
long as the panel is up.

**GNOME Shell 51 removed `ui/pointerWatcher.js`.** `panelVisibilityManager.js`
imported it at module level, so on 51 the whole extension failed to load. The
module is now vendored as `pointerWatcher.js` (a verbatim copy of the 50.6
file: same `getPointerWatcher()`/`addWatch()`/`_removeWatch()` API, built on
`global.get_pointer()` and the core idle monitor, both still present in 51),
and `metadata.json` declares `"51"`. Works unchanged on the older shells.

Smaller fixes that came out of the above: `_isHovering()` computes the panel
rect live instead of reading a `_staticBox` that is only refreshed when a show
animation completes; the fullscreen check uses the panel's own monitor instead
of `primaryMonitor`, which was wrong on multi-head setups; and the
blocking-menu signal is disconnected in `destroy()` instead of leaking.

## Layout of the history

The history is deliberately two layers, so the patches never get tangled up
with upstream's code:

    upstream-v126   pristine upstream tree, exactly as shipped (tagged)
    HEAD            + the local fixes

So the entire patch set is always one command away:

    git diff upstream-v126..HEAD

and can be exported for a bug report or a merge request with:

    git format-patch upstream-v126

## Installing

On a machine with a checkout:

    ./install.sh

On a machine without one, in a single command — `install.sh` notices that it
is not running from a checkout, fetches the repository into a temporary
directory and installs that:

    gh api repos/paolocalosso/hidetopbar-patched/contents/install.sh \
        -H "Accept: application/vnd.github.raw" | bash

This repository is **private**, so both halves of that command need GitHub
credentials: `gh` to read the script, and — for the fetch step — `gh`, an ssh
key on the account, or a git credential helper holding a token. The script
tries git over https, git over ssh, `gh`, and finally an anonymous tarball
download, in that order, and says which one worked. If you ever make the
repository public, the usual form starts working with nothing but curl:

    curl -fsSL https://raw.githubusercontent.com/paolocalosso/hidetopbar-patched/main/install.sh | bash

Either way the script copies everything except the repo's own files into
`~/.local/share/gnome-shell/extensions/hidetopbar@mathieu.bidon.ca`,
recompiles the GSettings schemas, enables the extension, and prints how to
restart the shell.

    --dry-run      show what would be copied and change nothing
    --force        install over a newer installed version (see below)
    --no-enable    install the files but leave the extension alone
    --ref REF      fetch a branch, tag or commit other than main
    --repo O/N     fetch from a fork

`--ref` and `--repo` only apply to the fetching form, and through a pipe there
is no argv to put them on, so pass them in the environment instead:

    ... | HIDETOPBAR_REF=upstream-v126 bash

Restarting afterwards is the one step that cannot be automated: GNOME Shell 45+
imports `extension.js` as an ES module and keeps it in the module cache, so
disabling and re-enabling the extension does *not* re-read changed files. On
X11 press `Alt+F2` and type `r`; on Wayland log out and back in.

## After GNOME updates the extension

The bugs come back, because the update replaced the files on disk. If you know
nothing else changed, just reinstall:

    ./install.sh

`install.sh` refuses to run if the installed `metadata.json` reports a *newer*
version than this repo, because that would throw a real upstream update away.
In that case, bring the new upstream in and look at it first:

    ./pull-installed.sh    # copy the installed files over the working tree
    git diff               # every hunk is upstream replacing your version

A file that reverted to upstream is a patch you are about to lose. Decide file
by file: `git checkout -- <file>` keeps your patched version, or commit
upstream's and re-apply the fixes on top using
`git diff upstream-v126 -- panelVisibilityManager.js` as the reference. Then
`./install.sh` and re-tag the new baseline.

`pull-installed.sh` refuses to run on a dirty working tree — otherwise you
cannot tell your own edits from upstream's.

## Debugging

`convenience.js` has a `DEBUG` function with an `if(false)` switch. Flip it to
`if(true)`, reload, and watch:

    journalctl -f -o cat /usr/bin/gnome-shell | grep hidetopbar

Every `show()` logs the pointer position, the panel geometry and the fullscreen
state; every blocked `hide()` logs why it was blocked. That is how the three
bugs above were finally separated from each other.

## Licence

GPL-3.0-or-later, same as upstream. See `COPYING.txt`.
