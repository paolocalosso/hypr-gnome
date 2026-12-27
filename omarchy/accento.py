#!/usr/bin/env python3
"""Accento preso dallo sfondo, come Hypr Paper, per il tema hypr-gnome di Omarchy.

    accento.py            aggiorna adesso
    accento.py --segui    aggiorna a ogni cambio di sfondo

Scrive l'accento in ~/.config/omarchy/themes/hypr-gnome/colors.toml e chiede a
Omarchy di rileggere il tema: bordi, barra, terminali e app seguono. Con un altro
tema non fa niente. Per un accento fisso: ACCENTO_FISSO=1 in
~/.config/omarchy/hypr-gnome.conf
"""
import colorsys
import fcntl
import os
import re
import subprocess
import sys
from pathlib import Path

CASA = Path.home()
STATO = CASA / ".local/state/omarchy/current"
COLORI = CASA / ".config/omarchy/themes/hypr-gnome/colors.toml"
CONF = CASA / ".config/omarchy/hypr-gnome.conf"


def attivo():
    try:
        if re.search(r"^ACCENTO_FISSO=1", CONF.read_text(), re.M):
            return False
    except OSError:
        pass
    try:
        return (STATO / "theme.name").read_text().strip() == "hypr-gnome"
    except OSError:
        return False


def pixel(immagine):
    """L'immagine ridotta a ~120 px, in terne RGB. Dei video, il primo fotogramma."""
    r = subprocess.run(["magick", f"{immagine}[0]", "-resize", "120x120>", "-background", "black",
                        "-alpha", "remove", "-colorspace", "sRGB", "-depth", "8", "rgb:-"],
                       capture_output=True, timeout=30)
    if r.returncode or not r.stdout:
        raise RuntimeError(r.stderr.decode(errors="replace").strip() or "immagine non letta")
    return zip(*[iter(r.stdout)] * 3)


def accento(punti):
    """Lo stesso criterio di Hypr Paper (helper.js, accentColor): tra i gruppi
    abbastanza presenti il più vivace, portato a una luminosità da bordo."""
    gruppi, totale = {}, 0
    for r, g, b in punti:
        h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
        chiave = (("g", min(3, int(v * 4))) if s < 0.15
                  else (int(h * 18) % 18, min(2, int(s * 3)), min(2, int(v * 3))))
        gruppo = gruppi.setdefault(chiave, [0, 0, 0, 0])
        for i, x in enumerate((1, r, g, b)):
            gruppo[i] += x
        totale += 1
    migliore, punteggio, dominante = None, -1.0, None
    for n, r, g, b in gruppi.values():
        hsv = colorsys.rgb_to_hsv(r / n / 255, g / n / 255, b / n / 255)
        _, s, v = hsv
        if dominante is None or n > dominante[0]:
            dominante = (n, hsv)
        quota = n / totale
        if quota < 0.015 or s < 0.2 or v < 0.3:
            continue
        luce = (v / 0.45) ** 2 if v < 0.45 else 0.6 if v > 0.95 else 1
        p = quota ** 0.35 * s ** 1.6 * luce
        if p > punteggio:
            punteggio, migliore = p, hsv
    h, s, v = migliore or dominante[1]
    if migliore:
        s = max(0.35, min(0.9, s))
    return "#%02x%02x%02x" % tuple(
        round(x * 255) for x in colorsys.hsv_to_rgb(h, s, max(0.55, min(0.9, v))))


def aggiorna():
    if not attivo():
        return
    try:
        sfondo = (STATO / "background").resolve(strict=True)
        nuovo = accento(pixel(sfondo))
        testo = COLORI.read_text()
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as e:
        print(f"accento: {e}", file=sys.stderr)
        return
    dopo = re.sub(r'^accent = "#[0-9a-fA-F]{6}"', f'accent = "{nuovo}"', testo, count=1, flags=re.M)
    if dopo == testo:
        return
    tmp = COLORI.with_suffix(".tmp")
    tmp.write_text(dopo)
    tmp.replace(COLORI)
    print(f"accento: {nuovo}", flush=True)
    subprocess.run(["omarchy-theme-refresh"], stdin=subprocess.DEVNULL, check=False)


def segui():
    blocco = open(Path(os.environ.get("XDG_RUNTIME_DIR") or "/tmp") / "hypr-gnome-accento.lock", "w")
    try:
        fcntl.flock(blocco, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return  # ce n'è già uno
    aggiorna()
    # Il collegamento allo sfondo e il nome del tema cambiano in questa cartella.
    spia = subprocess.Popen(["inotifywait", "-mq", "-e", "create,moved_to,close_write",
                             "--format", "%f", str(STATO)], stdout=subprocess.PIPE, text=True)
    for nome in spia.stdout:
        if nome.strip() in ("background", "theme.name"):
            aggiorna()


if __name__ == "__main__":
    if sys.argv[1:] == ["--segui"]:
        segui()
    elif not sys.argv[1:]:
        aggiorna()
    else:
        sys.exit(__doc__)
