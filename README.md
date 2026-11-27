# Hypr Motion (PoC)

Animazioni di apertura e chiusura delle finestre in stile Hyprland per GNOME Shell 51,
con curve bezier personalizzabili (anche con overshoot) e quattro stili:
`popin`, `slide`, `slidefade`, `fade` (più `default` = animazione di GNOME).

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
  `_destroyWindowDone` di GNOME, così `kill-window-effects` continua a funzionare.

L'easing è calcolato in JS (solver cubic-bezier come in CSS), perciò qualsiasi curva va bene.
Un timeout di sicurezza (durata + 1 s) chiude l'animazione anche se l'attore non riceve frame,
quindi una finestra non può restare "appesa".

## Limiti del PoC

- Solo finestre normali: dialoghi e transienti tengono l'animazione di GNOME.
- Niente minimizza/ripristina, cambio workspace o spostamenti (prossimi passi).
- `slide` calcola il bordo più vicino del monitor della finestra; su multi-monitor può
  scorrere sopra il monitor accanto.
- Usa API private della Shell (`_skippedActors`, `_destroying`, `_destroyWindowDone`...):
  verificate su GNOME Shell 51.1.
