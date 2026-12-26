# hypr-gnome su niri (prova)

La stessa aria di hypr-gnome senza GNOME Shell: [niri](https://github.com/niri-wm/niri)
26.04, compositor Wayland in Rust, con le animazioni di Hypr Motion, blur, angoli
e bordi nativi e niente title bar. Si installa **accanto** a GNOME.

```bash
cd niri
./install.sh --system   # la prima volta: pacchetti apt e niri compilato (sudo)
./install.sh            # poi basta questo: barra e configurazione
```

Poi esci dalla sessione e, al login, scegli **Niri** dall'ingranaggio. Per tornare
a GNOME: `Super+Shift+E`, e al login scegli la sessione di prima.

niri non è nei repository Ubuntu: `--system` lo compila dal tag `v26.04` insieme a
`xwayland-satellite` (app X11), con i sorgenti in `~/.cache/hypr-gnome`. Serve
[Rust](https://rustup.rs) 1.92 o successivo. Se `niri` c'è già, da qualunque fonte, usa quello.

## Cosa c'è

| GNOME | Qui |
|---|---|
| Hypr Motion: `popin` 80%, 400/250 ms | stesse durate e curve, shader in `config.kdl` |
| Hypr Motion: `morph`, 350 ms | shader di ridimensionamento |
| Rounded Window Corners | raggio 18, bordo 2 px, ombra |
| Blur My Shell | terminali, file manager, menù, launcher |
| Hypr Paper | sfondo e colore già scelti in GNOME, letti all'avvio |
| Open Bar Trilands | `trilands/`, barra in Rust con le misure e i colori presi da Open Bar |
| Tema `css/vince_mag-dark-gruvbox` | app GTK, menù col blur, barra, launcher, notifiche, cursore |
| Launchpad Search | provvisorio: fuzzel |

I valori sono quelli **predefiniti** delle estensioni: se in GNOME li hai cambiati,
riportali in `config.kdl`.

## Finestre

Il tiling è disattivato: ogni finestra si apre libera. Senza title bar si spostano
con **`Super` + trascina** e si ridimensionano con **`Super` + tasto destro**. Per
riavere le colonne, in `~/.config/niri/local.kdl`:
`window-rule { open-floating false; }`.

`Super+F` massimizza tenendo la finestra libera. Il massimizza dell'app (doppio
clic sulla headerbar) usa invece quello di niri, che la mette sotto a tutte le
finestre libere.

## Barra

Tre isole col colore dello sfondo: workspace e titolo, orologio, rete / volume /
batteria. Clic o rotella sui punti cambiano workspace; sul volume, clic = muto e
rotella = ±5%. Il blur segue la forma delle isole.

Se Open Bar è impostata su Trilands o Islands, `sessione.py` ne copia altezza,
margine, bordo, raggi (anche per zona), colori, trasparenza e font in
`~/.config/niri/trilands.conf`; altrimenti valgono i colori del tema. Il file viene
riscritto a ogni avvio: i valori si cambiano da Open Bar in GNOME.

## Title bar

`prefer-no-csd` la toglie alle app che accettano le decorazioni del server
(terminali, Qt). Le altre se la disegnano da sole:

- **GTK / libadwaita**: la headerbar resta, coi comandi dell'app. I pulsanti
  finestra li nasconde già il tema del repository (`UNITE FIX`).
- **Firefox**: *Personalizza barra degli strumenti* → attiva *Barra del titolo*:
  Firefox la chiede al sistema, e niri non la disegna.
- **Chrome / Chromium**: *Impostazioni → Aspetto → Usa barra del titolo e bordi di
  sistema*.
- **Electron**: dipende dall'app; cerca un'opzione "native" per la cornice.

## Scorciatoie

| Tasti | |
|---|---|
| `Super+T` / `Super+D` / `Super+E` | terminale / launcher / file |
| `Super+Q` | chiudi |
| `Super+frecce` | finestra più vicina |
| `Super+Ctrl+frecce` | aggancia a metà schermo; ripetuto, ripristina |
| `Super+F` | massimizza / ripristina |
| `Super+C` | centra |
| `Super+V` | affianca o libera questa finestra |
| `Super+O` | panoramica |
| `Super+1…5` | workspace |
| `Super+Shift+?` | elenco completo |

## File

- `config.kdl` — tutta la configurazione, uguale su ogni PC
- `sessione.py` — all'avvio: colore, sfondo, barra, notifiche. Rilancialo a mano
  per riavviarli
- `trilands/` — la barra (`cargo test` per le prove)
- `affianca.py` — aggancio ai lati e massimizza
- `fuzzel.ini` — launcher
- `~/.config/niri/local.kdl` — monitor, scala e gusti di questo PC; vince su tutto

niri ricarica la configurazione a ogni salvataggio. Se qualcosa non va:
`niri validate`, `journalctl --user -u niri -e`.

## Limiti

- Niente riduzione a icona.
- Un solo colore di bordo per tutti i monitor (Hypr Paper ne ha uno per monitor).
- Lo sfondo si cambia ancora da GNOME.
- Il blur delle finestre mostra lo sfondo, non le finestre sotto (è quello leggero).
  In `config.kdl` c'è come avere quello vero, che niri dà per sperimentale.
- Nei menù GTK con la freccia il blur sporge un poco sopra il menù.
- La barra non ha le icone delle app (tray), né menù, né Global Menu, e non si nasconde.
- Nessun agente per le password di sistema (polkit) né impostazioni rapide.

## Togliere

`./install.sh --disable` mette da parte `~/.config/niri` senza cancellare nulla. Per
togliere anche niri compilato da qui:

```bash
sudo rm /usr/local/bin/{niri,niri-session,xwayland-satellite} \
        /usr/local/share/wayland-sessions/niri.desktop \
        /usr/local/share/xdg-desktop-portal/niri-portals.conf \
        /etc/systemd/user/{niri.service,niri-shutdown.target}
```

L'installer ferma il servizio utente di mako (`systemctl --user mask`), che su Ubuntu
partirebbe anche in GNOME; `--disable` lo riattiva.
