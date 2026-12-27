# hypr-gnome su Omarchy

L'aspetto di questo repository portato su [Omarchy](https://omarchy.org) (4.6 o
successivo). Omarchy è già Hyprland con barra, pannelli, notifiche, blocco,
menù e temi: qui c'è solo quello che gli manca. Niente da compilare, niente sudo.

```sh
git clone -b omarchy https://github.com/paolocalosso/hypr-gnome.git
cd hypr-gnome/omarchy
./install.sh                 # da un terminale dentro Omarchy; rilancialo per aggiornare
./install.sh --millnautilus  # in più, Millnautilus come file manager
./install.sh --disable       # rimette Omarchy com'era, senza cancellare nulla
```

## Cosa fa chi

| Prima (GNOME / niri) | Su Omarchy |
| --- | --- |
| Open Bar Trilands | barra di Omarchy + plugin **`hypr-gnome.isole`**, che disegna le tre isole |
| Hypr Motion, angoli, ombre, blur | **`hypr-gnome.lua`** (Hyprland li fa di suo, qui ci sono i valori) |
| Niente title bar | **`hypr-gnome.lua`** spegne quelle che Omarchy mette alle finestre libere |
| Finestre libere, senza tiling | modalità *floating* di Omarchy, attivata dall'installer |
| Aggancio a metà schermo | **`hypr-gnome.lua`**: Super+Ctrl+frecce, ripetuto rimette com'era |
| Accento dallo sfondo (Hypr Paper) | **`accento.py`** |
| Tema vince_mag-dark-gruvbox | tema **`hypr-gnome`**, più GTK 3/4, icone e cursore (**`tema-app.sh`**) |
| Isle: timer e testi | plugin **`hypr-gnome.isle`** |
| Isle: musica, calendario, promemoria | Omarchy (widget Media, orologio, promemoria) |
| Impostazioni rapide, password di sistema, OSD, notifiche | Omarchy |
| Spotlight, Clipboard, Caffeine, Night light, dock | Omarchy |
| Scelta sfondo | Omarchy: Super+Ctrl+Spazio |
| Global menu, icone sul desktop | non portati |

## Tasti

Valgono quelli di Omarchy (Super+K li elenca). In più:

| Tasti | |
| --- | --- |
| Super+Ctrl+frecce | metà sinistra, destra, alta, bassa; di nuovo: com'era |
| Super+trascina · Super+tasto destro | sposta · ridimensiona (di Omarchy) |
| Super+T | libera / affianca la finestra (di Omarchy) |

In un gruppo di finestre, Super+Ctrl+sinistra/destra passano da una all'altra come
in Omarchy.

## Regolazioni

- `~/.config/hypr/hypr-gnome-local.lua`: regole di questo PC, vincono su tutto e
  l'installer non le tocca. Per esempio, blur più leggero:
  `hl.config({ decoration = { blur = { passes = 2 } } })`
- Accento fisso: `ACCENTO_FISSO=1` in `~/.config/omarchy/hypr-gnome.conf`, poi
  scrivilo in `~/.config/omarchy/themes/hypr-gnome/colors.toml` e
  `omarchy theme refresh`. Gli aggiornamenti lo conservano.
- Tuoi sfondi: `~/.config/omarchy/backgrounds/hypr-gnome/`
- Isole, in `~/.config/omarchy/shell.json` alla voce `hypr-gnome.isole`:
  `opacity` (0.6), `inset` (4), `padding` (8), `radius` (30)
- Timer e testi: alla voce `hypr-gnome.isle`, `focusMinutes`, `breakMinutes`,
  `lyrics`. Cambiarli azzera un timer in corso.
- PC lento: *Appearance > Animations Off* di Omarchy toglie blur, ombre e
  animazioni, anche le nostre. Senza scheda grafica succede da solo.

## Da sapere

- I testi vengono da [lrclib.net](https://lrclib.net): riceve titolo, artista,
  album e durata, e solo a riquadro aperto. `"lyrics": false` li spegne.
- Le isole si appoggiano alla forma interna della barra di Omarchy, che non è
  un'interfaccia garantita. Se un aggiornamento la cambia, le isole spariscono e la
  barra resta usabile, senza fondo: `omarchy bar background none` le ridà il contrasto.
- Con un altro tema di Omarchy restano isole, animazioni e scorciatoie; GTK,
  icone, cursore e accento tornano quelli di Omarchy.
- `foot.ini` del tema ha il vetro già dentro: vale per i terminali aperti dopo.

## Prove

Provato su Omarchy 4.6.3 in una macchina virtuale con grafica emulata:
installazione, secondo giro, rimozione, riavvio, cambio sfondo e tema, isole, blur,
aggancio, gruppi, scala 1.25, barra verticale, timer, testi (con un finto
lrclib), Millnautilus. **Non** provato su un PC vero (fluidità, consumi) né con
più monitor.
