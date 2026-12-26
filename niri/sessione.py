#!/usr/bin/env python3
"""Avvio della sessione niri: sfondo, colore d'accento, barra e notifiche.

Lo sfondo e il colore sono quelli già scelti in GNOME con Hypr Paper (letti da
gsettings, mai scritti). Senza Hypr Paper: lo sfondo di GNOME, o il primo della
raccolta, e l'accento predefinito del tema.

    sessione.py             avvia (o riavvia) tutto
    sessione.py --colori    scrive solo i file dei colori
"""
import ast
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import unquote, urlparse

QUI = Path(__file__).resolve().parent
CONF = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "niri"
DATI = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
HYPR_PAPER = DATI / "gnome-shell/extensions/hypr-paper@oprtorino.net/schemas"
OPEN_BAR = DATI / "gnome-shell/extensions/openbar@neuromorph/schemas"
ISLE = DATI / "gnome-shell/extensions/isle@zickrian.github.io/schemas"
ACCENTO = (131, 165, 152)  # #83a598


def gsettings(schema, chiave, schemadir=None):
    cmd = ["gsettings"]
    if schemadir:
        if not (schemadir / "gschemas.compiled").exists():
            return ""
        cmd += ["--schemadir", str(schemadir)]
    try:
        r = subprocess.run(cmd + ["get", schema, chiave],
                           capture_output=True, text=True, timeout=5)
        if r.returncode:
            return ""
        testo = r.stdout.strip()
        testo = {"true": "True", "false": "False"}.get(testo, testo)
        return str(ast.literal_eval(testo.removeprefix("@as ")))
    except (OSError, subprocess.TimeoutExpired, ValueError, SyntaxError):
        return ""


def hypr_paper(chiave):
    testo = gsettings("org.gnome.shell.extensions.hypr-paper", chiave, HYPR_PAPER)
    try:
        return json.loads(testo)
    except ValueError:
        return None


def rgb_valido(v):
    return (isinstance(v, list) and len(v) == 3
            and all(isinstance(x, (int, float)) and 0 <= x <= 255 for x in v))


def accento():
    colori = hypr_paper("monitor-colors")
    colori = colori if isinstance(colori, dict) else {}
    for v in (hypr_paper("focus-color"), colori.get("idx:0"), *colori.values()):
        if rgb_valido(v):
            return tuple(round(x) for x in v)
    return ACCENTO


def scrivi(percorso, testo):
    """Scrittura atomica: niri ricarica il file appena cambia."""
    if percorso.exists() and percorso.read_text() == testo:
        return
    tmp = percorso.with_name(percorso.name + ".tmp")
    tmp.write_text(testo)
    tmp.replace(percorso)


def stile_barra(hexa):
    """Le misure e i colori di Open Bar, se è configurata a Trilands o Islands;
    altrimenti bastano i predefiniti della barra (tema vince_mag-dark-gruvbox)."""
    righe = ["# Scritto da sessione.py (Open Bar + colore dello sfondo)", f"accento=#{hexa}"]

    def leggi(chiave):
        return gsettings("org.gnome.shell.extensions.openbar", chiave, OPEN_BAR)

    def colore(chiave):
        try:
            return "#%02x%02x%02x" % tuple(
                max(0, min(255, round(float(x) * 255))) for x in ast.literal_eval(leggi(chiave)))
        except (ValueError, SyntaxError, TypeError):
            return ""

    if leggi("bartype") in ("Trilands", "Islands"):
        coppie = [("altezza", leggi("height")), ("margine", leggi("margin")),
                  ("bordo", leggi("bwidth")), ("raggio", leggi("bradius")),
                  ("sfondo", colore("iscolor")), ("sfondo-alfa", leggi("isalpha")),
                  ("testo", colore("fgcolor")), ("evidenza", colore("trihcolor")),
                  ("evidenza-alfa", leggi("trihalpha")), ("font", leggi("font"))]
        if leggi("tri-radius-custom") == "True":
            for qui, la in (("sinistra", "left"), ("centro", "center"), ("destra", "right")):
                raggi = [leggi(f"tri-radius-{la}-{a}") for a in ("tl", "tr", "br", "bl")]
                if all(raggi):
                    coppie.append((f"raggi-{qui}", ",".join(raggi)))
        righe += [f"{k}={v}" for k, v in coppie if v]
    return "\n".join(righe + stile_isle()) + "\n"


def stile_isle():
    """Le scelte già fatte nelle preferenze di Isle, e il tema di icone."""
    def leggi(chiave):
        return gsettings("org.gnome.shell.extensions.isle", chiave, ISLE)

    icone = gsettings("org.gnome.desktop.interface", "icon-theme")
    coppie = [("icone", icone), ("isle-ritardo", leggi("hover-delay")),
              ("isle-apri", "clic" if leggi("open-on") == "click" else ""),
              ("isle-testi", "no" if leggi("lyrics-online") == "False" else "")]
    return [f"{k}={v}" for k, v in coppie if v]


def scrivi_colori(rgb):
    hexa = "%02x%02x%02x" % rgb
    CONF.mkdir(parents=True, exist_ok=True)
    scrivi(CONF / "colors.kdl",
           "// Scritto da sessione.py: colore d'accento dello sfondo.\n"
           f'layout {{\n    border {{ active-color "#{hexa}"; }}\n'
           f'    insert-hint {{ color "#{hexa}80"; }}\n}}\n')
    scrivi(CONF / "trilands.conf", stile_barra(hexa))
    scrivi(CONF / "fuzzel.ini",
           f'include={QUI / "fuzzel.ini"}\n[colors]\nborder={hexa}ff\n')
    return hexa


def monitor():
    """[(nome, larghezza, altezza, x, y)] in pixel logici, da sinistra."""
    for _ in range(20):
        try:
            r = subprocess.run(["niri", "msg", "--json", "outputs"],
                               capture_output=True, text=True, timeout=5)
            if r.returncode == 0:
                out = [(n, o["logical"]) for n, o in json.loads(r.stdout).items()
                       if o.get("logical")]
                if out:
                    return sorted(((n, l["width"], l["height"], l["x"], l["y"])
                                   for n, l in out), key=lambda m: (m[3], m[4]))
        except (OSError, ValueError, subprocess.TimeoutExpired):
            pass
        time.sleep(0.25)
    return []


def sfondo_comune():
    uri = gsettings("org.gnome.desktop.background", "picture-uri")
    if uri.startswith("file://"):
        p = Path(unquote(urlparse(uri).path))
        # quello composto da Hypr Paper copre tutti i monitor: su uno solo no
        if p.is_file() and "hypr-paper" not in str(p):
            return p
    trovati = sorted((QUI.parent / "wallpapers").glob("*/*.jpg"))
    return trovati[0] if trovati else None


def sfondi(schermi):
    """{nome monitor: immagine}. Le chiavi di Hypr Paper sono "LxA@x,y" o "idx:n";
    in niri le posizioni possono essere diverse: poi vale la sola dimensione."""
    mappa = hypr_paper("monitor-wallpapers")
    mappa = {k: Path(v) for k, v in (mappa if isinstance(mappa, dict) else {}).items()
             if isinstance(v, str) and Path(v).is_file()}
    comune = sfondo_comune()
    scelti = {}
    for i, (nome, w, h, x, y) in enumerate(schermi):
        stessa = next((v for k, v in mappa.items() if k.startswith(f"{w}x{h}@")), None)
        img = (mappa.get(f"{w}x{h}@{x},{y}") or mappa.get(f"idx:{i}") or stessa
               or next(iter(mappa.values()), None) or comune)
        if img:
            scelti[nome] = img
    return scelti


def trova_barra():
    """trilands compilata da install.sh: nel repository, o nel PATH."""
    qui = QUI / "trilands/target/release/trilands"
    return str(qui) if qui.exists() else "trilands"


def avvia(*cmd):
    """Sostituisce l'eventuale copia già in esecuzione."""
    if not shutil.which(cmd[0]):
        print(f"sessione: manca {cmd[0]}", file=sys.stderr)
        return
    subprocess.run(["pkill", "-u", str(os.getuid()), "-x", Path(cmd[0]).name], check=False)
    subprocess.Popen(cmd, start_new_session=True, stdin=subprocess.DEVNULL)


def scrivi_mako():
    """La configurazione di mako dell'utente, più il "non disturbare" della barra:
    restano solo le notifiche urgenti."""
    casa = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    sua = casa / "mako/config"
    testo = sua.read_text() if sua.is_file() else ""
    f = casa / "niri/mako.conf"
    f.write_text(testo.rstrip() + "\n\n[mode=do-not-disturb]\ninvisible=1\n\n"
                 "[mode=do-not-disturb urgency=critical]\ninvisible=0\n")
    return str(f)


def main():
    hexa = scrivi_colori(accento())
    if "--colori" in sys.argv[1:]:
        return
    if not os.environ.get("NIRI_SOCKET"):
        sys.exit("sessione: va lanciato dentro niri (oppure usa --colori)")
    args = []
    for nome, img in sfondi(monitor()).items():
        args += ["-o", nome, "-m", "fill", "-i", str(img)]
    avvia("swaybg", *(args or ["-c", "1b1d1c"]))
    avvia(trova_barra())
    avvia("mako", "--config", scrivi_mako(), "--border-color", f"#{hexa}", "--background-color", "#1b1d1ce6",
          "--text-color", "#e3e2be", "--border-radius", "14", "--border-size", "2",
          "--default-timeout", "6000")


if __name__ == "__main__":
    main()
