# hypr-gnome su CachyOS

L'aspetto di questo repository portato su [CachyOS](https://cachyos.org), edizione
**Hyprland (Noctalia)**: nell'installatore è una delle scelte del desktop
(pacchetto `cachyos-hypr-noctalia`). Hyprland fa finestre ed effetti, Noctalia
barra, pannelli, notifiche e blocco: qui c'è quasi solo configurazione. Niente da
compilare, niente sudo.

```sh
git clone -b cachyos https://github.com/paolocalosso/hypr-gnome.git
cd hypr-gnome/cachyos
./install.sh                 # da un terminale del desktop; rilancialo per aggiornare
./install.sh --millnautilus  # in più, Millnautilus come file manager
./install.sh --disable       # rimette CachyOS com'era, senza cancellare nulla
```

Al primo avvio Noctalia mostra la sua finestra di benvenuto: chiudila con
*Get Started* prima di installare.

## Cosa fa chi

| Prima (GNOME / niri) | Su CachyOS |
| --- | --- |
| Open Bar Trilands | barra di Noctalia, divisa in tre isole da **`noctalia.toml`** |
| Widget della barra, impostazioni rapide, OSD, notifiche, password di sistema | Noctalia |
| Hypr Motion, angoli, ombre, blur | **`hypr-gnome.lua`** (Hyprland li fa di suo, qui ci sono i valori) |
| Niente title bar | Hyprland non ne mette |
| Finestre libere, senza tiling | **`hypr-gnome.lua`** (CachyOS affianca) |
| Aggancio a metà schermo | **`hypr-gnome.lua`**: Super+Ctrl+frecce, ripetuto rimette com'era |
| Accento dallo sfondo (Hypr Paper) | **`accento.py`** |
| Tema vince_mag-dark-gruvbox | tavolozza **`hypr-gnome`** per Noctalia, terminale e Qt; foglio GTK 3/4; icone e cursore |
| Isle: timer e testi | plugin ufficiali di Noctalia `timer` e `lyrics`, attivati dall'installer |
| Isle: musica, calendario | Noctalia |
| Spotlight, Clipboard, Caffeine, Night light, dock | Noctalia (il dock è spento: Super+Z) |
| Global menu, icone sul desktop | non portati |

## Tasti

Valgono quelli di CachyOS (`~/.config/hypr/config/binds.lua`), tranne le frecce
con Super+Ctrl, che lì cambiano workspace:

| Tasti | |
| --- | --- |
| Super+Ctrl+frecce | metà sinistra, destra, alta, bassa; di nuovo: com'era |
| Super+Pag↑/Pag↓ | workspace precedente / successivo; con Shift ci porta la finestra |
| Super+Ctrl+Pag↓ | primo workspace vuoto |
| Super+E | Millnautilus al posto di Dolphin, solo se installato |

Di CachyOS, i più utili: Super+Spazio applicazioni, Super+Invio terminale, Super+Q
chiude, Super+trascina sposta, Super+tasto destro ridimensiona, Super+Alt+Spazio
affianca o libera la finestra, Super+X pannello di controllo, Super+Shift+W sfondo,
Super+Z impostazioni.

## Regolazioni

- `~/.config/hypr/hypr-gnome-local.lua`: regole di questo PC, vincono sulle nostre
  e l'installer non le tocca. PC lento:
  `hl.config({ decoration = { blur = { passes = 2 }, shadow = { enabled = false } } })`.
  Per riavere l'affiancamento:
  `hl.window_rule({ name = "hypr-gnome-libere", enabled = false })`
- Barra e pannelli: Super+Z. Quello che cambi lì vince su `noctalia.toml`.
- Non modificare `~/.config/noctalia/hypr-gnome.toml`, che si riscrive a ogni
  aggiornamento: metti le tue voci in `~/.config/noctalia/z-mio.toml`, letto dopo.
- Accento fisso: `ACCENTO_FISSO=1` in `~/.config/noctalia/hypr-gnome.conf` e il
  colore alla voce `primary` di `~/.config/noctalia/palettes/hypr-gnome.json`.
- Tuoi sfondi: `~/.local/share/hypr-gnome/sfondi/`

## Da sapere

- Il plugin dei testi chiede a servizi in rete la canzone in ascolto. Si spegne da
  Super+Z, Plugins.
- Se scegli un'altra tavolozza da Super+Z, l'accento dallo sfondo si ferma; le
  isole restano.
- La barra tra le isole è trasparente, e un pannello *attached* ne eredita il fondo.
  Se aggiungi un plugin il cui pannello si apre senza sfondo, mettilo su *floating*
  nelle sue impostazioni.
- Le applicazioni GTK già aperte prendono il nuovo accento quando le riapri.
- Dolphin tiene le icone Breeze, che seguono l'accento.

## Prove

Provato con i pacchetti di CachyOS di fine 2026 (Hyprland 0.57, Noctalia 5.8) in
una macchina virtuale con grafica emulata: installazione, secondo giro, rimozione,
reinstallazione, riavvio, isole e clic su ogni widget, blur, finestre libere,
aggancio, scala 1.25, cambio sfondo, GTK, Dolphin, Millnautilus. Lì il pannello del
timer e i testi superano il limite di tempo dei plugin, perché l'emulazione è lenta:
provati a parte, a velocità piena sotto sway, funzionano. **Non** provato su un PC
vero (fluidità, consumi, batteria, Bluetooth), con più monitor, né partendo
dall'installatore di CachyOS.
