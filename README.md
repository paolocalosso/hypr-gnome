# blur-my-rounded-window-corners — Setup & Manutenzione

Configurazione per far funzionare insieme **Blur My Shell** e **Rounded Window Corners**
su Ubuntu 25.10 (GNOME Shell 49) con angoli arrotondati e blur nativo.

Basato su: https://github.com/dbrun3/blur-my-rounded-window-corners

---

## Componenti

| File | Scopo |
|---|---|
| `patches/GnomeShell_BlurEffect__rounded_corners_mask.patch` | Aggiunge `corner-radius` a `ShellBlurEffect` (C) |
| `patches/BlurMyShell_Add_corner_radius_to_NativeDynamicBlurEffect_UI.patch` | Espone `corner-radius` nella UI di BMS (backup) |
| `patches/RoundedWindowCorners_bms_compatibility-3.patch` | Compatibilità RWC+BMS (backup) |
| `scripts/check-and-repatch-gnome.sh` | Rebuild automatica dopo aggiornamento gnome-shell |
| `etc/apt/apt.conf.d/99gnome-blur-patch` | Hook apt che lancia lo script dopo ogni upgrade |

---

## Installazione da zero

### 1. Copia i file nelle posizioni corrette

```bash
mkdir -p ~/patches ~/scripts
cp patches/* ~/patches/
cp scripts/check-and-repatch-gnome.sh ~/scripts/
chmod +x ~/scripts/check-and-repatch-gnome.sh
sudo cp etc/apt/apt.conf.d/99gnome-blur-patch /etc/apt/apt.conf.d/
```

### 2. Installa le estensioni pre-patchate da dbrun3

Scarica l'ultima release da:
https://github.com/dbrun3/blur-my-rounded-window-corners/releases

```bash
# Estrai blur-my-shell
tar -xzf blur-my-shell.tar.gz -C ~/.local/share/gnome-shell/extensions/blur-my-shell@aunetx --strip-components=1

# Estrai rounded-window-corners
tar -xzf rounded-window-corners.tar.gz -C ~/.local/share/gnome-shell/extensions/rounded-window-corners@fxgn --strip-components=1
```

### 3. Prima build manuale di gnome-shell

```bash
# Abilita deb-src se necessario (Ubuntu 25.10 usa DEB822)
# Verifica: grep -r "deb-src" /etc/apt/sources.list.d/ubuntu.sources

# Installa dipendenze di build
sudo apt build-dep gnome-shell -y

# Forza la rebuild (svuota il version file)
echo "" > ~/.gnome-patched-version
bash ~/scripts/check-and-repatch-gnome.sh 2>&1 | tee ~/gnome-patch-build.log
```

La build richiede **15-30 minuti**. Segui il progresso con:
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
Nessuna azione richiesta. Quando Ubuntu aggiorna `gnome-shell`, l'hook apt
rileva la nuova versione e lancia la rebuild in background.
Arriverà una notifica desktop a inizio e fine processo.
Al termine: **logout/login**.

### Aggiornamento manuale forzato
```bash
echo "" > ~/.gnome-patched-version
bash ~/scripts/check-and-repatch-gnome.sh 2>&1 | tee ~/gnome-patch-build.log
```

### Verifica stato attuale
```bash
cat ~/.gnome-patched-version          # versione patchata registrata
dpkg -l gnome-shell | awk '/^ii/{print $3}'   # versione installata
apt-cache policy gnome-shell | head -3         # confronto repo vs installato
```

---

## Note tecniche

- La versione patchata ha suffisso `+patched1` (es. `49.0-1ubuntu1.2+patched1`)
  che la rende sempre prioritaria rispetto alla versione ufficiale del repo.
- I test di build (`meson test`) vengono saltati con `DEB_BUILD_OPTIONS=nocheck`
  perché richiedono una sessione D-Bus non disponibile in fase di build.
- BMS e RWC vengono scaricate già pre-patchate dalla release di dbrun3,
  non richiedono patch manuale.
- Il file `~/.gnome-patched-version` traccia l'ultima versione patchata installata.
  Se viene eliminato, la rebuild riparte automaticamente al prossimo apt upgrade.

---

## File di stato locali (non nel repo)

| File | Contenuto | Come ripristinare |
|---|---|---|
| `~/.gnome-patched-version` | Versione patchata attiva | `echo "X.X+patched1" > ~/.gnome-patched-version` |
| `~/gnome-patch-build.log` | Log ultima build | Si ricrea automaticamente |
| `~/gnome-shell-build/` | Sorgenti e build temporanei | Si ricrea automaticamente |