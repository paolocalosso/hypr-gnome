#!/usr/bin/env python3
"""Accento preso dallo sfondo, come Hypr Paper, per Noctalia.

Noctalia lo esegue all'avvio e a ogni cambio di sfondo ([hooks] in
~/.config/noctalia/hypr-gnome.toml). Riscrive l'accento della tavolozza
hypr-gnome e la fa rileggere: barra, pannelli, bordi, terminale, GTK e Qt seguono.
Con un'altra tavolozza non fa niente. Per un accento fisso: ACCENTO_FISSO=1 in
~/.config/noctalia/hypr-gnome.conf
"""
import colorsys
import fcntl
import json
import os
import re
import subprocess
import sys
from pathlib import Path

CONF = Path.home() / ".config/noctalia"
TAVOLOZZA = CONF / "palettes/hypr-gnome.json"


def noctalia(*args):
    r = subprocess.run(["noctalia", "msg", *args], capture_output=True, text=True, timeout=15)
    if r.returncode:
        raise RuntimeError(r.stderr.strip() or r.stdout.strip())
    return r.stdout.strip()


def attivo():
    try:
        if re.search(r"^ACCENTO_FISSO=1", (CONF / "hypr-gnome.conf").read_text(), re.M):
            return False
    except OSError:
        pass
    return noctalia("color-scheme-get") == "custom hypr-gnome"


def pixel(immagine):
    """L'immagine ridotta a ~120 px, in terne RGB (ffmpeg c'è già con Dolphin)."""
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", str(immagine), "-frames:v", "1", "-vf",
                        "scale=120:120:force_original_aspect_ratio=decrease",
                        "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, timeout=30)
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


def main():
    # Con più monitor il gancio parte una volta per schermo: uno alla volta.
    blocco = open(Path(os.environ.get("XDG_RUNTIME_DIR") or "/tmp") / "hypr-gnome-accento.lock", "w")
    fcntl.flock(blocco, fcntl.LOCK_EX)
    if not attivo():
        return
    sfondo = noctalia("wallpaper-get")
    nuovo = accento(pixel(sfondo))
    tavolozza = json.loads(TAVOLOZZA.read_text())
    if tavolozza["dark"]["primary"] == nuovo:
        return
    tavolozza["dark"]["primary"] = nuovo
    tmp = TAVOLOZZA.with_suffix(".tmp")
    tmp.write_text(json.dumps(tavolozza, indent=2) + "\n")
    tmp.replace(TAVOLOZZA)
    noctalia("config-reload")
    print(f"accento: {nuovo}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as e:
        sys.exit(f"accento: {e}")
