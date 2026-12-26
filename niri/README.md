# hypr-gnome su niri (prova)

La stessa aria di hypr-gnome senza GNOME Shell: [niri](https://github.com/niri-wm/niri)
26.04, compositor Wayland in Rust, con le animazioni di Hypr Motion, blur, angoli
e bordi nativi e niente title bar. Si installa **accanto** a GNOME.

```bash
cd niri
./install.sh --system   # la prima volta: pacchetti apt e niri compilato (sudo)
./install.sh            # poi basta questo: solo la configurazione
```

Poi esci dalla sessione e, al login, scegli **Niri** dall'ingranaggio. Per tornare
a GNOME: `Super+Shift+E`, e al login scegli la sessione di prima.

niri non è nei repository Ubuntu: `--system` lo compila dal tag `v26.04` insieme a
`xwayland-satellite` (app X11), con i sorgenti in `~/.cache/hypr-gnome`. Serve
[Rust](https://rustup.rs). Se `niri` c'è già, da qualunque fonte, usa quello.

## Cosa c'è

| GNOME | Qui |
|---|---|
| Hypr Motion: `popin` 80%, 400/250 ms | stesse durate e curve, shader in `config.kdl` |
| Hypr Motion: `morph`, 350 ms | shader di ridimensionamento |
| Rounded Window Corners | raggio 18, bordo 2 px, ombra |
| Blur My Shell | terminali, file manager, menù, launcher |
| Hypr Paper | sfondo e colore già scelti in GNOME, letti all'avvio |
| Open Bar Trilands | provvisorio: waybar a tre isole |
| Launchpad Search | provvisorio: fuzzel |

I valori sono quelli **predefiniti** delle estensioni: se in GNOME li hai cambiati,
riportali in `config.kdl`.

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
| `Super+frecce` | cambia finestra (`+Ctrl` la sposta) |
| `Super+F` / `Super+M` | colonna a tutta larghezza / massimizza |
| `Super+R` | larghezza ⅓, ½, ⅔ |
| `Super+V` | finestra libera ↔ affiancata |
| `Super+O` | panoramica |
| `Super+1…5` | workspace |
| `Super+Shift+?` | elenco completo |

## File

- `config.kdl` — tutta la configurazione, uguale su ogni PC
- `sessione.py` — all'avvio: colore, sfondo, barra, notifiche. Rilancialo a mano
  per riavviarli
- `waybar.jsonc`, `waybar.css`, `fuzzel.ini` — barra e launcher
- `~/.config/niri/local.kdl` — monitor, scala e gusti di questo PC; vince su tutto

niri ricarica la configurazione a ogni salvataggio. Se qualcosa non va:
`niri validate`, `journalctl --user -u niri -e`.

## Limiti

- Niente riduzione a icona.
- Un solo colore di bordo per tutti i monitor (Hypr Paper ne ha uno per monitor).
- Lo sfondo si cambia ancora da GNOME.
- Il blur mostra lo sfondo, non le finestre sotto (è quello leggero). Le finestre
  libere hanno quello vero, sperimentale: sparisce durante apertura e chiusura.
- La barra non ha blur: niri sfocherebbe anche gli spazi tra le isole.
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

L'installer ferma i servizi utente di waybar e mako (`systemctl --user mask`), che
su Ubuntu partirebbero anche in GNOME; `--disable` li riattiva.
