#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
# SPDX-FileCopyrightText: 2026 Paolo Calosso
"""Build dist/<uuid>.shell-extension.zip for extensions.gnome.org.

    python3 tools/pack.py

Compiles the translations first. The compiled schema is left out: GNOME
Shell 44+ compiles it on install, and EGO asks not to ship it.
"""
import json, pathlib, subprocess, sys, zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / 'src'
subprocess.run([sys.executable, str(ROOT / 'tools' / 'i18n.py'), 'mo'], check=True)

uuid = json.loads((SRC / 'metadata.json').read_text())['uuid']
out = ROOT / 'dist' / f'{uuid}.shell-extension.zip'
out.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    for f in sorted(SRC.rglob('*')):
        if f.is_file() and f.name != 'gschemas.compiled':
            z.write(f, f.relative_to(SRC))
    z.write(ROOT / 'LICENSE', 'LICENSE')
print(out.relative_to(ROOT))
for name in zipfile.ZipFile(out).namelist():
    print('  ' + name)
