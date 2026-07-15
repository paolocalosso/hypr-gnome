# blur-my-rounded-window-corners

Patch set per avere **angoli arrotondati sulle finestre con sfondo blurrato** su GNOME Shell 49/50 (Ubuntu).

Combina:
- patch a `gnome-shell` che aggiunge `corner-radius` a `ShellBlurEffect` (C)
- patch a **Blur My Shell v72** (BMS) che forza il `corner_radius` via `gi://Blur`
- patch a **Rounded Window Corners Reborn** (RWC) per compatibilità con BMS patchato

Tested su: Ubuntu con GNOME Shell 49, 50.

---

## Componenti

| File | Scopo |
|---|---|
| `patches/GnomeShell_BlurEffect__rounded_corners_mask.patch` | Aggiunge `corner-radius` a `ShellBlurEffect` (C) — **critico**, invariato |
| `patches/BlurMyShell_v72_gnome50.patch` | Patch per BMS upstream v72 su GNOME 50 (forza `corner_radius` con `Shell.BlurEffect` patchato + fallback `gi://Blur`) |
| `patches/RoundedWindowCorners_main_gnome50_bms_compat.patch` | Patch per RWC upstream main su GNOME 50 (BMS compat: usa `get_last_child()`) |
| `patches/BlurMyShell_Add_corner_radius_to_NativeDynamicBlurEffect_UI.patch` | Vecchia patch dbrun3 (riferimento storico, non usare su v72) |
| `patches/RoundedWindowCorners_bms_compatibility.patch` | Vecchia patch dbrun3 (riferimento storico, non usare su main) |
| `extensions/blur-my-shell@aunetx.tar.gz` | BMS v72 patchata per GNOME 50 |
| `extensions/rounded-window-corners@fxgn.tar.gz` | RWC main patchata per GNOME 50 + BMS compat |
| `scripts/check-and-repatch-gnome.sh` | Rebuild automatica dopo aggiornamento gnome-shell |
| `etc/apt/apt.conf.d/99gnome-blur-patch` | Hook apt che lancia lo script dopo ogni upgrade |

---

## Prerequisito: libreria `gnome-rounded-blur`

BMS v72 usa `gi://Blur` per passare `corner_radius` al blur shader. Senza la lib installata in path corretti, GJS non trova `Blur-1.0.typelib` → `HAS_BLUR_LIB=false` → **angoli neri squadrati** sulle finestre blurrate.

### Build + install

Pacchetti dev richiesti:

```bash
sudo apt install libglib2.0-dev pkg-config libmutter-18-dev
```

```bash
git clone https://github.com/kancko/gnome-rounded-blur.git
cd gnome-rounded-blur
meson setup build --prefix=/usr
meson compile -C build
sudo meson install -C build
sudo ldconfig
```

> **Nota:** `--prefix=/usr` è necessario. Il default `/usr/local` mette il typelib in `/usr/local/lib/x86_64-linux-gnu/girepository-1.0/`, path che GJS **non** cerca di default → BMS fallisce il load.

### Alternativa: installa in `/usr/local` + symlink

```bash
cd gnome-rounded-blur && meson setup build && meson compile -C build && sudo meson install -C build
sudo ln -sf /usr/local/lib/x86_64-linux-gnu/girepository-1.0/Blur-1.0.typelib \
            /usr/lib/x86_64-linux-gnu/girepository-1.0/Blur-1.0.typelib
sudo ldconfig
```

### Verifica

```bash
ldconfig -p | grep blur-effect
ls /usr/lib/x86_64-linux-gnu/girepository-1.0/Blur-1.0.typelib
```

Entrambi devono restituire un path valido. Dopo install: **logout/login** (typelib è cached per sessione GJS).

---

## Installazione rapida (raccomandata)

Dopo aver installato `gnome-rounded-blur` (sezione sopra):

```bash
bash install.sh
```

Lo script verifica prerequisiti, copia patch/hook, estrae le estensioni, lancia la build di `gnome-shell` patchato. Al termine: **logout/login**.

---

## Installazione manuale

### 1. Copia i file nelle posizioni corrette

```bash
mkdir -p ~/patches ~/scripts
cp patches/* ~/patches/
cp scripts/check-and-repatch-gnome.sh ~/scripts/
chmod +x ~/scripts/check-and-repatch-gnome.sh
sudo cp etc/apt/apt.conf.d/99gnome-blur-patch /etc/apt/apt.conf.d/
```

### 2. Installa le estensioni pre-patchate

```bash
# Blur My Shell
mkdir -p ~/.local/share/gnome-shell/extensions/blur-my-shell@aunetx
tar -xzf extensions/blur-my-shell@aunetx.tar.gz \
    -C ~/.local/share/gnome-shell/extensions/blur-my-shell@aunetx \
    --strip-components=1
glib-compile-schemas ~/.local/share/gnome-shell/extensions/blur-my-shell@aunetx/schemas/

# Rounded Window Corners
mkdir -p ~/.local/share/gnome-shell/extensions/rounded-window-corners@fxgn
tar -xzf extensions/rounded-window-corners@fxgn.tar.gz \
    -C ~/.local/share/gnome-shell/extensions/rounded-window-corners@fxgn \
    --strip-components=1
glib-compile-schemas ~/.local/share/gnome-shell/extensions/rounded-window-corners@fxgn/schemas/
```

### 3. Prima build manuale di gnome-shell

```bash
sudo ~/scripts/check-and-repatch-gnome.sh --rebuild --force
```

La build richiede **15–30 minuti**. Segui il progresso con:
```bash
tail -f ~/gnome-patch-build.log
```

### 4. Dopo la build: logout/login

Verifica che tutto sia ok:
```bash
apt-cache policy gnome-shell | head -3
# Atteso: Installed: X.X+patched1 / Candidate: X.X+patched1

gdbus call --session \
  --dest org.gnome.Shell \
  --object-path /org/gnome/Shell \
  --method org.gnome.Shell.Eval \
  'imports.gi.Shell.BlurEffect.new().corner_radius !== undefined'
# Atteso: (true, 'true')
```

---

## Manutenzione ordinaria

### Aggiornamento automatico
Nessuna azione richiesta. L'hook apt esegue solo un check veloce a ogni
invocazione di dpkg (istantaneo, nessuna rebuild inline). Se rileva un
gnome-shell nuovo non patchato, schedula la rebuild come unità systemd
transient (`gnome-blur-repatch`) che parte a fine transazione apt, quando i
lock sono liberi. Arriverà una notifica desktop a inizio e fine processo.
Al termine: **logout/login**.

Se la build fallisce, la versione viene marcata in
`/var/lib/gnome-blur-patch/failed` e **non viene ritentata a ogni apt**:
correggi il problema e rilancia manualmente con `--force`.

### Aggiornamento manuale forzato
```bash
sudo ~/scripts/check-and-repatch-gnome.sh --rebuild --force
```

### Verifica stato attuale
```bash
cat /var/lib/gnome-blur-patch/version
dpkg -l gnome-shell | awk '/^ii/{print $3}'
apt-cache policy gnome-shell | head -3
# Rebuild in corso / log dell'unità:
systemctl status gnome-blur-repatch.service 2>/dev/null
tail -f ~/gnome-patch-build.log
```

---

## Note tecniche

- La versione patchata ha suffisso `+patched1` (es. `50.0-1ubuntu1+patched1`)
  che la rende sempre prioritaria rispetto alla versione ufficiale del repo.
- I test di build (`meson test`) vengono saltati con `DEB_BUILD_OPTIONS=nocheck`
  perché richiedono una sessione D-Bus non disponibile in fase di build.
- BMS e RWC nel repo sono già pre-patchate per GNOME 50. Se viene rilasciata
  una nuova versione upstream compatibile, aggiorna i tar.gz nel repo.
  La rebuild di gnome-shell **non tocca più le estensioni**: sono indipendenti
  dalla versione del pacchetto.
- Il file `/var/lib/gnome-blur-patch/version` traccia l'ultima versione patchata
  installata. Se viene eliminato, la rebuild riparte al prossimo apt upgrade.
- La rebuild gira come unità systemd transient staccata da apt: evita i
  conflitti sui lock apt/dpkg (una rebuild dentro l'hook `DPkg::Post-Invoke`
  fallirebbe sempre, perché apt tiene `lock-frontend` durante gli hook).
- Il version file viene scritto **solo dopo** aver verificato che la versione
  patchata risulti effettivamente installata; in caso di errore viene scritto
  `/var/lib/gnome-blur-patch/failed`, che blocca i retry automatici.

---

## Troubleshooting

### Rebuild che riparte a ogni `apt` (versioni vecchie dello script)
Le versioni precedenti dello script eseguivano la rebuild *dentro* l'hook apt:
`apt build-dep` e `dpkg -i` fallivano per i lock tenuti da apt, ma il version
file veniva scritto comunque → loop di rebuild a ogni invocazione di dpkg.
Fix: reinstalla hook e script aggiornati, poi lancia una rebuild forzata:
```bash
cp scripts/check-and-repatch-gnome.sh ~/scripts/ && chmod +x ~/scripts/check-and-repatch-gnome.sh
sudo cp etc/apt/apt.conf.d/99gnome-blur-patch /etc/apt/apt.conf.d/
sudo ~/scripts/check-and-repatch-gnome.sh --rebuild --force
```

### Angoli neri squadrati sulle finestre blurrate
`gi://Blur` non carica. Verifica:
```bash
ldconfig -p | grep blur-effect
ls /usr/lib/x86_64-linux-gnu/girepository-1.0/Blur-1.0.typelib
```
Se mancano → rivedi sezione "Prerequisito: libreria gnome-rounded-blur".

### Build gnome-shell fallisce sulla patch
Controlla `~/gnome-patch-build.log`. La patch `GnomeShell_BlurEffect__rounded_corners_mask.patch`
potrebbe non applicarsi pulita su una versione nuova di gnome-shell — va rifatta manualmente.

---

## File di stato locali (non nel repo)

| File | Contenuto | Come ripristinare |
|---|---|---|
| `/var/lib/gnome-blur-patch/version` | Versione patchata attiva | Si risincronizza da solo al primo check |
| `/var/lib/gnome-blur-patch/failed` | Versione la cui build è fallita (blocca i retry) | `sudo rm` dopo aver risolto, o rebuild con `--force` |
| `~/gnome-patch-build.log` | Log delle build | Si ricrea automaticamente |
| `~/gnome-shell-build/` | Sorgenti e build temporanei | Si ricrea automaticamente |

> Il vecchio `~/.gnome-patched-version` viene migrato automaticamente in
> `/var/lib/gnome-blur-patch/version` alla prima esecuzione.
