# Global Menu, patched

A local build of [Global Menu](https://github.com/Unmade760/orbit-global-menu)
(`global-menu@unmade.space`, version 1.1.4 from extensions.gnome.org), kept in
git like the other `*-patched` projects, so that the local patch is visible and
survives updates.

## History

1. **Import as shipped**: 1.1.4 exactly as installed from extensions.gnome.org.
2. **version 99** in `metadata.json`, so extensions.gnome.org never offers an
   update that would overwrite the patch.
3. **The appearance patch** (to import, see below): with Blur my Shell's popup
   blur active, colour, radius and blur of the menus are left to BMS alone
   (`appearance.js`, made on the IdeaPad on 18 November 2026, with a backup
   `appearance.js.bak-20261118` next to it).

## Importing the patch from the IdeaPad

The patch was written on the IdeaPad and only lives there. On the IdeaPad,
from this repository:

```bash
./pull-installed.sh          # copies the installed extension in here
git checkout -- metadata.json   # keep version 99 (the installed one says 5)
git diff                     # should be appearance.js only
git commit -am "Leave the menus' colour, radius and blur to Blur my Shell's popup blur"
git push
```

Then on the other machines `git pull && ./install.sh`.

## Install

```bash
./install.sh            # --force the first time over an edited install
```

It refuses to overwrite an installed tree that differs from this repository
(that's what `pull-installed.sh` is for), saves the installed tree as
`global-menu@unmade.space.bak-<date>.tar.gz` next to it, compiles the schema
and re-enables the extension. Then log out and back in.
