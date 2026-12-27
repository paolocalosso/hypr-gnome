# hypr-gnome

Tutto il mio setup GNOME 51 in un solo repository: estensioni patchate e mie,
tema GTK, gnome-shell patchato per il blur con angoli arrotondati e la
schermata di login. Un pull e un install, su ogni PC.

```bash
git clone <url>/hypr-gnome.git ~/Documents/projects/hypr-gnome
cd ~/Documents/projects/hypr-gnome
./install.sh            # parte utente, niente sudo
./install.sh --system   # la prima volta (o dopo un aggiornamento di gnome-shell)
```

Aggiornare dopo aver fatto push da un altro PC:

```bash
./install.sh --pull
```

Poi logout/login (Wayland carica il codice nuovo delle estensioni solo così).

## Contenuto

| Cartella | Cosa | Componente |
|---|---|---|
| `shell/blur-my-rounded-window-corners` | patch di gnome-shell + BMS e RWC patchati (tarball) | `gnome-shell` (sudo), `bms-rwc` |
| `extensions/hidetopbar-patched` | Hide Top Bar patchata | `hidetopbar` |
| `extensions/openbar-patched` | Open Bar con Trilands | `openbar` |
| `extensions/omnipanel-patched` | OmniPanel patchata (solo dove serve) | `omnipanel` |
| `extensions/global-menu-patched` | Global Menu | `global-menu` |
| `extensions/hypr-motion` | animazioni finestre stile Hyprland | `hypr-motion` |
| `extensions/hypr-paper` | cambio sfondo + colori per il bordo RWC | `hypr-paper` |
| `extensions/menu-switch-animation` | animazione dei menù della barra | `menu-switch-animation` |
| `extensions/shell-desktop-icons` | icone del desktop disegnate dalla Shell | `shell-desktop-icons` |
| `extensions/gnome-spotlight` | Launchpad Search (TypeScript, build con bun) | `gnome-spotlight` |
| `extensions/isle` | Isle, fork con isola centrale per Open Bar Trilands (Rust + estensione) | `isle` |
| `apps/millnautilus` | file manager a colonne Miller (GTK4/libadwaita) | `millnautilus` |
| `css/vince_mag-dark-gruvbox` | tema GTK/Shell, accento dallo sfondo di Hypr Paper | `theme`, `theme-root` (sudo) |
| `css/gdm-custom` | personalizzazione GDM | `gdm` (sudo) |
| `niri` | prova: sessione niri (Rust) accanto a GNOME, stessi effetti | `niri/install.sh` (a parte) |
| `omarchy` | lo stesso aspetto su Omarchy (Arch + Hyprland), senza GNOME | `omarchy/install.sh` (a parte) |
| `cachyos` | lo stesso aspetto su CachyOS (Hyprland + Noctalia), senza GNOME | `cachyos/install.sh` (a parte) |
| `wallpapers` | raccolta di sfondi (1920x1080, 1920x1200) | `wallpapers` |
| (GitHub, vinceliuice) | icone Tela-circle nord e cursori Qogir | `icons` (sudo) |

`./install.sh --list` elenca i componenti; `--only a,b` e `--skip a,b`
restringono l'installazione.

## Cosa fa install.sh

- **Senza opzioni**: installa le estensioni nella cartella utente (salvando
  prima ogni estensione già presente in `<uuid>.bak-<data>.tar.gz` accanto a
  lei), le abilita, e fa puntare `~/.themes/vince_mag-dark-gruvbox`,
  `~/.config/gtk-3.0` e `~/.config/gtk-4.0` alla copia del tema in questo
  repository. I link o le cartelle di prima restano come
  `*.bak-hypr-gnome-<data>`; `gtk-3.0/bookmarks` (non versionato) viene
  copiato nella nuova posizione. `hypr-accent.css` (gtk-3.0 e gtk-4.0) resta
  nel repo col colore predefinito `#83a598` e va tenuto (senza, GTK 3 scarta
  tutto il foglio): Hypr Paper lo riscrive a ogni sfondo, e l'installer lo
  segna `skip-worktree` così git non lo vede come modificato.
- **Isle** si compila con cargo (Rust ≥ 1.92 per isle-shelf; `target/` resta
  in `extensions/isle`, ignorato da git): senza cargo il componente viene
  saltato con un avviso. Il suo installer abilita da sé l'estensione e il
  servizio utente `isled`.
- **Millnautilus** gira dal repo: l'installer copia il `.desktop` e il servizio
  D-Bus `org.freedesktop.FileManager1` in `~/.local/share` facendoli puntare a
  `apps/millnautilus` (le copie diverse restano come `*.bak-hypr-gnome-<data>`)
  e lo imposta come predefinito per le cartelle (`xdg-mime`).
- **`--system`**: in più ricostruisce gnome-shell patchato (solo se non lo è
  già; 15-30 minuti) e installa l'hook apt, poi lancia `gdm-custom.sh`
  (interattivo). Chiede la password di sudo. Fa anche puntare
  `/root/.themes/vince_mag-dark-gruvbox`, `/root/.config/gtk-3.0` e
  `/root/.config/gtk-4.0` al tema del repository, così le poche app aperte da
  root (`sudo nautilus`, synaptic) hanno lo stesso aspetto; i vecchi restano
  come `*.bak-hypr-gnome-<data>`. Solo questo passo:
  `./install.sh --system --only theme-root`.
- **Icone e cursori** (con `--system`): `icons` scarica (o aggiorna) in
  `~/.cache/hypr-gnome` [Tela-circle](https://github.com/vinceliuice/Tela-circle-icon-theme)
  e [Qogir](https://github.com/vinceliuice/Qogir-icon-theme) e lancia i loro
  installer con sudo: Tela-circle solo nel colore `nord` (`Tela-circle-nord`,
  con le varianti chiara e scura), Qogir completo, in
  `/usr/share/icons`, che vedono sia l'utente sia root. Le versioni recenti
  di Qogir si chiamano `Qogir-Ubuntu-Dark` (prima `Qogir-ubuntu-dark`) e il
  loro installer toglie quelle col nome vecchio: se il cursore di GNOME
  puntava al nome vecchio, `install.sh` lo aggiorna. Solo questo passo:
  `./install.sh --system --only icons`.
- **`--force`**: passato agli installer `*-patched`, che altrimenti si fermano
  se l'estensione installata è stata modificata a mano (in quel caso
  `./pull-installed.sh` nella cartella del componente la riporta nel repo).
- **`--no-enable`**: installa senza abilitare.

## File locale per PC

Al primo avvio `install.sh` chiede se installare OmniPanel e scrive
`local.conf` (non versionato):

```ini
OMNIPANEL=yes        # minisforum: yes · IdeaPad/Toshiba: no
WALLPAPER_RES=1920x1080   # cartella di wallpapers/ per Hypr Paper
SKIP_ALWAYS=         # componenti da saltare sempre su questo PC
```

`./install.sh --reconfigure` rifà le domande. `WALLPAPER_RES` viene proposta
in base ai monitor collegati (1920x1200 se ce n'è uno, altrimenti 1920x1080);
in un `local.conf` di prima viene aggiunta da sola.

## Sfondi

`wallpapers/1920x1080` e `wallpapers/1920x1200` hanno gli stessi sfondi
ritagliati per le due risoluzioni (importati con la storia da
`gruvbox_wallpapers`). Il componente `wallpapers` imposta la cartella di Hypr
Paper su quella della risoluzione di questo PC, così uno sfondo nuovo arriva
su tutti i PC con `./install.sh --pull`. Per aggiungerne uno: ritaglialo nelle
due risoluzioni con lo stesso nome (`NN_1920x1080.jpg`, `NN_1920x1200.jpg`) e
committalo nelle due cartelle.

## Requisiti

- `glib-compile-schemas`, `rsync`, `tar`, `python3`, `git`
- [bun](https://bun.sh) per gnome-spotlight: se manca, `install.sh` lo
  installa per l'utente in `~/.bun` (installer ufficiale se c'è `unzip`,
  altrimenti lo zip della release estratto con python3); `msgfmt` (gettext)
  per le sue traduzioni
- per `--system`: le sorgenti apt di gnome-shell (lo script le abilita)

## Storia

Ogni cartella è stata importata con un subtree merge, quindi la storia completa
dei progetti originali è dentro il repository: è il secondo genitore di ogni
commit "Import …". Per vederla:

```bash
git log --oneline 'HEAD^{/Import hypr-paper}^2'
```

I vecchi repository restano come archivio.

Per riportare qui commit fatti nel frattempo su un vecchio repository:

```bash
git fetch <url-vecchio-repo> main
git merge -s subtree -Xsubtree=extensions/<nome> FETCH_HEAD
```

### Global Menu patchata

La patch (menù lasciati a Blur My Shell quando sfoca i popup) è in
`extensions/global-menu-patched/appearance.js`. Sui PC dove Global Menu era
stata copiata a mano da pCloud la prima installazione va forzata, perché la
copia installata dice version 5:

```bash
./install.sh --only global-menu --force
```
