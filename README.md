# Open Bar, patched

A local build of [Open Bar](https://github.com/neuromorph/openbar) (version 49
from extensions.gnome.org, uuid `openbar@neuromorph`) with a set of patches on
top, kept in git so that they are visible and survive updates. It works on a
single monitor and on several monitors with
[OmniPanel](../omnipanel-patched) alike, on GNOME Shell 45–51.

## The history

Each patch is one commit, so `git log` is the list and `git show <commit>` the
details.

1. **Import as shipped** — the v49 files before any local change.
2. **17 November** — width of the popup menu border (`mbwidth`); the date menu
   styling and `applyMenuStyles()` guarded, since an error there stopped the
   update and late indicators (pCloud, Claude) came out taller.
3. **Trilands: merged islands, background hover** (made on the Toshiba) —
   inside each of the three zones the buttons touch, without gaps or inner
   borders; the hover/focus highlight is a background colour (`trihcolor`,
   `trihalpha`) instead of a border.
4. **Trilands: corner radius per zone** — see below.
5. **Metadata** — shell versions 50 and 51 declared; version 99, so
   extensions.gnome.org never offers an "update" over these patches.

## Trilands zones radius

In **Bar Border**, turn on **Trilands Zones Radius**: the grid below it sets
each corner (top-left, top-right, bottom-right, bottom-left) of each zone
(left, center, right). The first button of a zone takes the left corners, the
last one the right corners, a lone button all four. Radii are limited to half
the bar height (minus the border with neon), like the bar's own. The first
time you turn it on, the 12 values start from the bar's Corner Radius; off,
Trilands looks as before.

The rules target the zone boxes by id (`#panelLeft`, `#panelCenter`,
`#panelRight`). OmniPanel's secondary panels use the same box names and copy
the main panel's classes, so the zones look the same on every monitor. The
ends of a zone come from St's `:first-child`/`:last-child`, which only count
visible children: OmniPanel's hidden clock placeholder and GNOME's hidden
indicators don't get in the way.

With **Isle**, the date menu stays in the centre box (transparent, as wide as
the island) and Isle draws its island on top: the center zone is empty on
screen and its radius has no visible effect. It matters on a machine without
Isle.

## Install

```bash
./install.sh            # from this checkout
```

The first time, over an install that carries edits of its own (the 17
November patches and their `.bak` files), it refuses and lists the
differences; once you've checked them, `./install.sh --force`. Every run first
saves the installed tree as `openbar@neuromorph.bak-<date>.tar.gz` next to it
and prints the command to go back. Then log out and back in (Wayland).

Options: `--dry-run`, `--force`, `--no-enable`; `./install.sh --help` for the
rest, including installing with no checkout.

`./pull-installed.sh` copies the installed extension back here, to see in
`git diff` what an upstream update changed against these patches.

The settings (the dconf keys under `/org/gnome/shell/extensions/openbar/`) are
not touched by installing: new keys start at their defaults.
