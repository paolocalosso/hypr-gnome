#!/usr/bin/env python3
"""Aggancia la finestra libera attiva a una metà dello schermo, o la massimizza.

    affianca.py sinistra|destra|alto|basso|pieno

Ripetere lo stesso comando riporta la finestra com'era. "pieno" serve al posto
del massimizza di niri, che sposta la finestra nel livello affiancato, sotto a
tutte quelle libere.
"""
import json
import os
import subprocess
import sys
from pathlib import Path

POSTI = {  # x, y, larghezza, altezza in percentuale dell'area libera
    "sinistra": (0, 0, 50, 100),
    "destra": (50, 0, 50, 100),
    "alto": (0, 0, 100, 50),
    "basso": (0, 50, 100, 50),
    "pieno": (0, 0, 100, 100),
}
MEMORIA = Path(os.environ.get("XDG_RUNTIME_DIR") or "/tmp") / "hypr-gnome-affianca.json"


def niri(*args):
    r = subprocess.run(["niri", "msg", *args], capture_output=True, text=True, check=True)
    return r.stdout


def azione(*args):
    niri("action", *map(str, args))


def main():
    posto = sys.argv[1] if len(sys.argv) == 2 else ""
    if posto not in POSTI:
        sys.exit(__doc__)
    finestra = json.loads(niri("--json", "focused-window"))
    if not finestra:
        return
    if not finestra["is_floating"]:
        azione("move-window-to-floating")
        finestra = json.loads(niri("--json", "focused-window"))
    ident = str(finestra["id"])
    try:
        memoria = json.loads(MEMORIA.read_text())
    except (OSError, ValueError):
        memoria = {}
    aperte = {str(w["id"]) for w in json.loads(niri("--json", "windows"))}
    memoria = {k: v for k, v in memoria.items() if k in aperte}

    larga, alta = finestra["layout"]["window_size"]
    voce = memoria.get(ident)
    # spostata o ridimensionata a mano dopo l'aggancio: si riparte da qui
    if voce and voce["dopo"] != geometria(finestra):
        voce = None

    if voce and voce["posto"] == posto:
        dx, dy = voce["sposta"]
        azione("set-window-width", voce["prima"][0])
        azione("set-window-height", voce["prima"][1])
        azione("move-floating-window", "-x", f"{dx:+}", "-y", f"{dy:+}")
        del memoria[ident]
    else:
        x, y, w, h = POSTI[posto]
        prima = voce["prima"] if voce else [larga, alta]
        origine = voce["origine"] if voce else finestra["layout"]["tile_pos_in_workspace_view"]
        azione("set-window-width", f"{w}%")
        azione("set-window-height", f"{h}%")
        azione("move-floating-window", "-x", f"{x}%", "-y", f"{y}%")
        dopo = attendi(finestra)
        ora = dopo["layout"]["tile_pos_in_workspace_view"]
        memoria[ident] = {
            "posto": posto, "prima": prima, "origine": origine, "dopo": geometria(dopo),
            "sposta": [origine[0] - ora[0], origine[1] - ora[1]],
        }
    MEMORIA.write_text(json.dumps(memoria))


def geometria(finestra):
    d = finestra["layout"]
    return [*d["window_size"], *map(round, d["tile_pos_in_workspace_view"])]


def attendi(prima):
    """L'app risponde al ridimensionamento con calma: aspetta che si fermi."""
    import time
    ultima, uguali = prima, 0
    for _ in range(20):
        time.sleep(0.05)
        ora = next(w for w in json.loads(niri("--json", "windows")) if w["id"] == prima["id"])
        uguali = uguali + 1 if geometria(ora) == geometria(ultima) else 0
        ultima = ora
        if uguali >= 4:
            break
    return ultima


if __name__ == "__main__":
    main()
