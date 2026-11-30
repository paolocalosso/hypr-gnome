# Hypr Motion (PoC)

Animazioni delle finestre in stile Hyprland per GNOME Shell 51 — apertura, chiusura,
riduzione a icona/ripristino e massimizzazione — con curve bezier personalizzabili
(anche con overshoot). Ogni gruppo ha stile, durata e curva propri:

- apertura/chiusura: `popin`, `slide`, `slidefade`, `fade`;
- riduzione a icona: in più `dock` (si rimpicciolisce verso l'icona della dock, o verso il
  centro in basso del monitor se la dock non pubblica la posizione delle icone); il ripristino ha stile,
  durata e curva suoi, predefiniti come l'apertura (`popin`, curva Hyprland, 400 ms);
- massimizzazione (anche ripristino, affiancamento, schermo intero): `morph`.

`default` usa l'animazione di GNOME.

Equivalente Hyprland dei valori di default:

```
bezier = myBezier, 0.05, 0.9, 0.1, 1.05
animation = windowsIn,  1, 4,   myBezier, popin 80%
animation = windowsOut, 1, 2.5, default,  popin 80%
```

## Installazione

```sh
./install.sh
# logout/login (Wayland), poi:
gnome-extensions enable hypr-motion@paolo.local
gnome-extensions prefs hypr-motion@paolo.local
```

**Disattiva le animazioni di apertura/chiusura di Burn My Windows** (o l'estensione intera):
le due si pestano i piedi.

## Come funziona

GNOME Shell collega i suoi handler `map` e `destroy` su `global.window_manager` con `.bind()`,
quindi non si possono sovrascrivere. L'estensione blocca quei due handler e collega i propri:

- per le finestre che non anima (dialoghi, menu, stile `default`, overview aperta, riduzione
  movimento attiva) chiama il metodo originale di GNOME, quindi il comportamento resta identico;
- in apertura lascia fare a GNOME la sua contabilità (`_skippedActors` → `completed_map`
  immediato) e poi anima l'attore con una `Clutter.Timeline`;
- in chiusura ritarda `completed_destroy` fino a fine animazione, usando `_destroying` e
  `_destroyWindowDone` di GNOME, così `kill-window-effects` continua a funzionare;
- riduzione/ripristino sostituiscono gli handler `minimize`/`unminimize` usando
  `_minimizing`/`_unminimizing` e i relativi `*Done` di GNOME;
- per la massimizzazione l'handler `size-change` di GNOME resta com'è (congela la finestra e
  fotografa il vecchio contenuto); su `size-changed` facciamo il morph dal vecchio al nuovo
  rettangolo: la foto sfuma sopra mentre la finestra vera cresce sotto, con la stessa
  dimensione visiva in ogni frame (anche durante l'overshoot).

L'easing è calcolato in JS (solver cubic-bezier come in CSS), perciò qualsiasi curva va bene.
Un timeout di sicurezza (durata + 1 s) chiude l'animazione anche se l'attore non riceve frame,
quindi una finestra non può restare "appesa".

## Limiti del PoC

- Solo finestre normali: dialoghi e transienti tengono l'animazione di GNOME.
- Niente cambio workspace o spostamenti (prossimi passi).
- `slide` calcola il bordo più vicino del monitor della finestra; su multi-monitor può
  scorrere sopra il monitor accanto.
- Usa API private della Shell (`_skippedActors`, `_destroying`, `_minimizing`, `_resizing`, `__animationInfo`...):
  verificate su GNOME Shell 51.1.
