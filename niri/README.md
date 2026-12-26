# hypr-gnome su niri (prova)

La stessa aria di hypr-gnome senza GNOME Shell: [niri](https://github.com/niri-wm/niri)
26.04, compositor Wayland in Rust, con le animazioni di Hypr Motion, blur, angoli
e bordi nativi e niente title bar. Si installa **accanto** a GNOME.

```bash
cd niri
./install.sh --system   # la prima volta, e quando servono pacchetti nuovi (sudo)
./install.sh            # poi basta questo: barra e configurazione
```

Poi esci dalla sessione e, al login, scegli **Niri** dall'ingranaggio. Per tornare
a GNOME: `Super+Shift+E`, e al login scegli la sessione di prima.

niri non è nei repository Ubuntu: `--system` lo compila dal tag `v26.04` insieme a
`xwayland-satellite` (app X11), con i sorgenti in `~/.cache/hypr-gnome`. Installa
anche ciò che manca: pacchetti, icone, cursore e Rust (serve 1.92 o successivo). Provato
da zero su Ubuntu 26.10: circa 20 minuti con 4 core, quasi tutti per compilare. Se `niri` c'è già, da qualunque fonte, usa quello.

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
| AppIndicator | icone e menù delle app nella barra |
| Isle | musica, timer, promemoria e calendario sotto l'orologio |
| Impostazioni rapide | pannello della barra, `Super+S` |
| Finestra della password di sistema | la mostra la barra |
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

Tre isole col colore dello sfondo: workspace e titolo, orologio con Isle, icone
delle app / rete / volume / batteria. Clic o rotella sui punti cambiano workspace; sul volume, clic = muto e
rotella = ±5%. Il blur segue la forma delle isole.

Se Open Bar è impostata su Trilands o Islands, `sessione.py` ne copia altezza,
margine, bordo, raggi (anche per zona), colori, trasparenza e font in
`~/.config/niri/trilands.conf`; altrimenti valgono i colori del tema. Il file viene
riscritto a ogni avvio: i valori si cambiano da Open Bar in GNOME.

**Icone delle app** (pCloud, Telegram…): clic sinistro apre l'app, o il menù se non
ha altro; clic destro il menù; rotella e clic centrale vanno all'app. I sottomenù si
aprono sul posto. Le icone vengono dal tema scelto in GNOME.

## Impostazioni rapide

Clic su rete o batteria, oppure `Super+S`. Si vede solo ciò che il PC ha:

- volume e uscita audio, luminosità (si trascinano, o rotella);
- Wi-Fi: reti, password, collega e scollega; Bluetooth: i dispositivi già abbinati;
- profilo energetico, non disturbare (passano solo le notifiche urgenti), luce
  notturna, microfono;
- blocca, sospendi (blocca prima), esci, riavvia e spegni (questi due con due clic).

## Password di sistema

Quando un'app chiede i permessi di amministratore, compare la finestra della password.
La barra non la verifica e non la salva: la passa all'helper di polkit, che fa il
controllo, e la cancella dalla memoria. `Esc` annulla; dopo tre errori si annulla da sé.
Con più amministratori, un clic sul nome passa al prossimo.

## Isle

La pillola al centro mostra il brano in riproduzione e il timer. Si apre passandoci
sopra col puntatore, con un clic o con `Super+I`; aperta col clic o da tastiera resta
finché non clicchi fuori o premi `Esc`.

- **Musica**: copertina, posizione, comandi e la riga del testo. I testi si cercano su
  LRCLIB, quindi titolo e artista vanno in rete: si spegne dalle preferenze di Isle.
- **Timer**: lavoro e pausa; le durate si cambiano a timer fermo, anche con la rotella.
- **Promemoria** e **Calendario**: scrivi e premi `Invio` (`Cena 20:30` prende l'ora).
- `Tab` o la rotella sulle linguette cambiano pagina.

I dati li tiene `isled`, lo stesso servizio di Isle in GNOME: sono gli stessi nelle due
sessioni. Apertura (al passaggio o al clic), ritardo e testi seguono le preferenze di Isle.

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
| `Super+I` | apre / chiude Isle |
| `Super+S` | impostazioni rapide |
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
- I menù hanno il blur solo nelle app con GTK 4.24 o successivo: sono loro a dire a niri
  quale sagoma sfocare. Gli altri restano senza.
- Di Isle mancano appunti, assistente vocale, scaffale dei file, chiamate, uso delle app
  e notifiche. Appunti e assistente, per sicurezza, `isled` li concede solo a GNOME Shell.
- Il calendario mostra gli eventi creati in Isle, non quelli degli account online.
- La barra non ha Global Menu e non si nasconde.
- Un dispositivo Bluetooth nuovo si abbina da GNOME o con `bluetoothctl`; le reti
  aziendali (802.1X) si configurano con `nmtui`. Niente VPN, né modalità aereo.
- La luce notturna si accende a mano, senza orari.
- Se la barra non è in esecuzione, nessuno chiede la password: le app ricevono un rifiuto.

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
