#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
# SPDX-FileCopyrightText: 2026 Paolo Calosso
"""Minimal gettext tooling (no gettext package needed).

    python3 tools/i18n.py pot   regenerate po/shell-desktop-icons.pot from src/*.js
    python3 tools/i18n.py mo    compile po/*.po into src/locale/<lang>/LC_MESSAGES/*.mo
"""
import ast, pathlib, re, struct, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
DOMAIN = 'shell-desktop-icons@oprtorino.net'
STR = r"'((?:[^'\\]|\\.)*)'"
SINGLE = re.compile(r"(?<![\w.])_\(\s*" + STR + r"\s*\)")
PLURAL = re.compile(r"ngettext\(\s*" + STR + r"\s*,\s*" + STR)


def unq(s):
    return s.replace("\\'", "'")


def esc(s):
    return s.replace('\\', '\\\\').replace('"', '\\"')


def pot():
    seen, out = {}, ['msgid ""', 'msgstr ""', '"Content-Type: text/plain; charset=UTF-8\\n"', '']
    for f in sorted((ROOT / 'src').glob('*.js')):
        text = f.read_text()
        for m in PLURAL.finditer(text):
            k = (unq(m[1]), unq(m[2]))
            seen.setdefault(k, f'{f.name}:{text[:m.start()].count(chr(10)) + 1}')
        for m in SINGLE.finditer(text):
            k = (unq(m[1]), None)
            seen.setdefault(k, f'{f.name}:{text[:m.start()].count(chr(10)) + 1}')
    for (sid, pl), ref in seen.items():
        out.append(f'#: src/{ref}')
        out.append(f'msgid "{esc(sid)}"')
        if pl:
            out += [f'msgid_plural "{esc(pl)}"', 'msgstr[0] ""', 'msgstr[1] ""', '']
        else:
            out += ['msgstr ""', '']
    (ROOT / 'po' / 'shell-desktop-icons.pot').write_text('\n'.join(out))
    print(f'{len(seen)} strings')


def parse_po(path):
    entries, cur, key = [], {}, None
    for line in path.read_text().splitlines() + ['']:
        line = line.strip()
        if not line or line.startswith('#'):
            if cur:
                entries.append(cur)
                cur, key = {}, None
            continue
        m = re.match(r'(msgid_plural|msgid|msgstr(?:\[\d\])?)\s+(".*")$', line)
        if m:
            key = m[1]
            cur[key] = ast.literal_eval(m[2])
        elif line.startswith('"'):
            cur[key] += ast.literal_eval(line)
    return entries


def mo():
    for po in sorted((ROOT / 'po').glob('*.po')):
        cat, missing = {}, []
        for e in parse_po(po):
            if 'msgid_plural' in e:
                k = e['msgid'] + '\0' + e['msgid_plural']
                v = '\0'.join(e[x] for x in sorted(e) if x.startswith('msgstr['))
            else:
                k, v = e['msgid'], e.get('msgstr', '')
            if not v.replace('\0', ''):
                missing.append(e['msgid'])
                continue
            cat[k] = v
        keys = sorted(cat)
        ids = b''.join(k.encode() + b'\0' for k in keys)
        strs = b''.join(cat[k].encode() + b'\0' for k in keys)
        n = len(keys)
        o_ids, o_strs = 28, 28 + n * 8
        base = 28 + n * 16
        table_i, table_s, pos_i, pos_s = [], [], 0, 0
        for k in keys:
            b = k.encode(); table_i += [len(b), base + pos_i]; pos_i += len(b) + 1
        for k in keys:
            b = cat[k].encode(); table_s += [len(b), base + len(ids) + pos_s]; pos_s += len(b) + 1
        data = struct.pack('<7I', 0x950412de, 0, n, o_ids, o_strs, 0, 0)
        data += struct.pack(f'<{2 * n}I', *table_i) + struct.pack(f'<{2 * n}I', *table_s) + ids + strs
        dest = ROOT / 'src' / 'locale' / po.stem / 'LC_MESSAGES' / f'{DOMAIN}.mo'
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        print(f'{po.name}: {n - 1} translated' + (f', MISSING: {missing}' if missing else ''))


{'pot': pot, 'mo': mo}[sys.argv[1]]()
