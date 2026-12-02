# Global Menu, patched

A local build of [Global Menu](https://github.com/Unmade760/orbit-global-menu)
(`global-menu@unmade.space`, version 1.1.4 from extensions.gnome.org), kept in
git like the other `*-patched` projects, so that the local patch is visible and
survives updates.

## History

1. **Import as shipped**: 1.1.4 exactly as installed from extensions.gnome.org.
2. **version 99** in `metadata.json`, so extensions.gnome.org never offers an
   update that would overwrite the patch.
3. **The appearance patch**: with Blur my Shell's popup blur active, colour,
   radius and blur of the menus are left to BMS alone, and the font size goes
   on the boxpointer (`appearance.js`, written on 18 November 2026; imported
   from the copy kept on pCloud).

## Install

```bash
./install.sh --force    # the first time: the installed copy says version 5
```

It refuses to overwrite an installed tree that differs from this repository
(that's what `pull-installed.sh` is for), saves the installed tree as
`global-menu@unmade.space.bak-<date>.tar.gz` next to it, compiles the schema
and re-enables the extension. Then log out and back in.
