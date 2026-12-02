# blur-my-rounded-window-corners

Patch set per avere **angoli arrotondati sulle finestre con sfondo blurrato** su GNOME Shell 49/50/51 (Ubuntu).

Combina:
- patch a `gnome-shell` che aggiunge `corner-radius` a `ShellBlurEffect` (C)
- **Blur My Shell** buildata da upstream `master` (supporta nativamente `corner_radius` via `gi://Blur`, **non più patchata**)
- patch a **Rounded Window Corners Reborn** (RWC) per compatibilità con BMS

Tested su: Ubuntu con GNOME Shell 49, 50. GNOME 51 (Ubuntu 26.10): port di RWC fatto, da testare.

---

## GNOME 51: port degli effetti shader di RWC (ottobre 2026)

GNOME Shell 51 ha rimosso `Shell.GLSLEffect`, su cui si basano i tre effetti di
RWC (`clip_shadow_effect`, `linear_filter_effect`, `rounded_corners_effect`):
senza port l'estensione non si carica. Il port nel tarball segue la
[PR #175 upstream](https://github.com/flexagoon/rounded-window-corners/pull/175)
(non ancora mergiata), ma resta **compatibile con 49/50**:

- `effect/shader_compat.js` sceglie a runtime la classe base:
  `Shell.GLSLEffect` se esiste (≤ 50), altrimenti `Clutter.ShaderEffect` (51);
- `installFragmentShader()` mette sul prototipo, prima di `registerClass`, il
  vfunc giusto: `vfunc_build_pipeline` + `add_glsl_snippet` su ≤ 50,
  `vfunc_get_static_snippet` con un `Cogl.Snippet` (codice in `set_post`, come
  il vecchio `is_replace=false`) su 51;
- `setUniformFloat()` imposta gli uniform per nome su 51 e per location
  (in cache per classe) su ≤ 50;
- `metadata.json` dichiara `["49","50","51"]`.

Lo shader `.frag` e le patch BMS-compat non cambiano. Quando upstream
mergia la PR #175 e il tarball viene rigenerato da main, questo port si può
sostituire con quello upstream (che però dichiara solo `"51"`).

La patch C a gnome-shell (`GnomeShell_BlurEffect__rounded_corners_mask.patch`)
si applica senza conflitti ai sorgenti di gnome-shell 51.1 (`git apply --check`);
la build vera va verificata con `install.sh --rebuild` sulla prima macchina
aggiornata.

---

## Stato BMS: patch v72 dismessa (agosto 2026)

Upstream ha assorbito tutto ciò che faceva `BlurMyShell_v72_gnome50.patch`:

- `src/effects/native_dynamic_gaussian_blur.js` importa `gi://Blur` da solo
  (`utils.is_usable_blur_module()`) e rileva `corner-radius` a runtime
  (`SUPPORTS_CORNER_RADIUS`), con fallback su `Shell.BlurEffect`;
- `corner-radius` + `corner-when-maximized` sono chiavi di schema ufficiali con
  la relativa UI in preferenze;
- `metadata.json` dichiara shell-version fino a 51, quindi niente più patch GNOME 50;
- `is_wayland` su GNOME ≥ 50 è gestito upstream senza chiamare
  `Meta.is_wayland_compositor()`.

In più master aggiunge il componente **Popups blur** (`src/components/popup/`):
blur su menù a tendina, quick settings, calendario/notifiche, OSD, switcher e
dialoghi, con raggio angoli separato per tipo di superficie.

Le vecchie patch BMS in `patches/` restano solo come riferimento storico: **non
vanno più applicate**.

Il tarball nel repo è buildato da upstream `master` @ **`01b81ed`** (2026-08-07),
con `version` forzata a 99 in `metadata.json` per impedire che extensions.gnome.org
sovrascriva l'installazione con la release ufficiale.

### Patch BMS ancora attive

Tutte **già incorporate nel tarball**: l'installazione non le applica a runtime,
vanno riapplicate solo quando si risincronizza BMS da upstream.

- `BlurMyShell_popup_background_color.patch` — colore di background
  configurabile per i popup (vedi sotto);
- `BlurMyShell_xwayland_late_surface_opacity.patch` e
  `BlurMyShell_border_frame_type.patch` — blur delle finestre XWayland /
  `--ozone-platform=x11` (Electron) al primo avvio e con decorazioni tolte da
  Unite;
- `BlurMyShell_popup_opt_in_surfaces.patch` — backport dell'API upstream con
  cui un'altra estensione iscrive le proprie superfici al blur dei popup (vedi
  sotto);
- `BlurMyShell_application_menus.patch` — blur dei menù delle applicazioni,
  Wayland **e XWayland** (vedi sotto);
- `BlurMyShell_application_menus_sigma_brightness.patch` — sigma e brightness
  propri per il blur dei menù delle applicazioni (va applicata dopo
  `BlurMyShell_application_menus.patch`, vedi sotto);
- `BlurMyShell_application_menus_opacity.patch` — opacità dei menù XWayland
  (Electron/Chromium), che disegnano uno sfondo opaco (va applicata dopo la
  patch di sigma e brightness, vedi sotto);
- `BlurMyShell_unblur_when_fullscreen.patch` — toglie il blur alle finestre a
  schermo intero (vedi sotto);
- `BlurMyShell_keep_blur_while_closing.patch` — il blur resta durante
  l'animazione di chiusura (vedi sotto, insieme alla patch RWC gemella).

Upstream dopo `01b81ed` ha riscritto il backend del blur (pipeline unificata,
Dual Kawase): **non** lo prendiamo, perché con la v78 compariva l'alone
semitrasparente attorno alle finestre. Dal master recente si portano solo i
pezzi che non dipendono dal nuovo backend.

---

## Componenti

| File | Scopo |
|---|---|
| `patches/GnomeShell_BlurEffect__rounded_corners_mask.patch` | Aggiunge `corner-radius` a `ShellBlurEffect` (C) — **critico**, invariato |
| `patches/RoundedWindowCorners_main_gnome50_bms_compat.patch` | Patch per RWC upstream main su GNOME 50 (BMS compat: usa `get_last_child()`) |
| `patches/BlurMyShell_popup_background_color.patch` | Colore + opacità di background dei popup configurabili — **attiva**, già nel tarball |
| `patches/BlurMyShell_v72_gnome50.patch` | **Obsoleta** — assorbita da upstream, riferimento storico |
| `patches/BlurMyShell_gnome50_meta_is_wayland.patch` | **Obsoleta** — gestita da upstream, riferimento storico |
| `patches/BlurMyShell_Add_corner_radius_to_NativeDynamicBlurEffect_UI.patch` | Vecchia patch dbrun3 (riferimento storico) |
| `patches/RoundedWindowCorners_keep_effect_while_closing.patch` | RWC: angoli e ombra restano durante l'animazione di chiusura |
| `patches/RoundedWindowCorners_unfocused_border.patch` | RWC: colore del bordo diverso per le finestre non attive |
| `patches/RoundedWindowCorners_wallpaper_border_color.patch` | RWC: colore del bordo dallo sfondo del monitor (Hypr Paper) |
| `patches/RoundedWindowCorners_bms_compatibility.patch` | Vecchia patch dbrun3 (riferimento storico, non usare su main) |
| `extensions/blur-my-shell@aunetx.tar.gz` | BMS upstream master `01b81ed` + patch colore background popup |
| `extensions/rounded-window-corners@fxgn.tar.gz` | RWC main patchata per GNOME 50 + BMS compat + effetti shader compatibili GNOME 51 |
| `scripts/check-and-repatch-gnome.sh` | Rebuild automatica dopo aggiornamento gnome-shell |
| `etc/apt/apt.conf.d/99gnome-blur-patch` | Hook apt che lancia lo script dopo ogni upgrade |

> **Perché RWC resta patchata:** BMS master inserisce ancora il suo blur actor
> con `insert_child_at_index(window_actor, 0)` e lo chiama
> `bms-application-blurred-widget`, mentre RWC main usa ancora `get_first_child()`
> in `unwrapActor()`. Senza la patch, RWC applica l'effetto al widget di BMS
> invece che alla finestra.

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

## Popups blur (menù, quick settings, notifiche)

Dopo l'installazione: **Estensioni → Blur my Shell → preferenze → Popups**.

Le chiavi di schema rilevanti (`org.gnome.shell.extensions.blur-my-shell.popup`),
con i default upstream:

| Chiave | Default | Cosa copre |
|---|---|---|
| `blur` | `true` | interruttore generale |
| `pipeline` | `pipeline_default_rounded` | pipeline usata per i popup |
| `sigma` / `brightness` | `30` / `0.6` | intensità e luminosità |
| `menu-corner-radius` | `20` | menù a tendina (incluso Arc Menu) |
| `quick-settings-corner-radius` | `36` | quick settings e calendario |
| `notification-corner-radius` | `18` | notifiche |
| `osd-corner-radius` | `28` | OSD volume/luminosità e switcher |
| `dialog-corner-radius` | `18` | dialoghi modali |
| `override-background` / `style-popup` | `true` / `3` | sostituzione dello sfondo del popup |
| `custom-background` | `false` | usa un colore scelto da te invece di quello dello stile |
| `background-color` | `(0.176,0.176,0.196,0.22)` | colore del popup, con l'alpha come opacità |

Se un'altra estensione tematizza i menù (es. Open Bar), abbassa lì l'alpha del
background dei menù, altrimenti copre il blur.

### Colore e trasparenza personalizzati

Aggiunta da `patches/BlurMyShell_popup_background_color.patch`. Upstream offre
solo i tre stili fissi di `styles/popup/base.css` (transparent/light/dark, più
il rilevamento automatico); l'interruttore **Custom color** dentro *Override
background* sblocca due controlli: **Color** (color picker) e **Opacity**
(slider 0.00–1.00).

Il default `(0.176, 0.176, 0.196, 0.22)` è esattamente `rgba(45, 45, 50, 0.22)`,
cioè il colore dello stile *dark*: attivare l'opzione senza toccare nulla non
cambia l'aspetto.

I due controlli scrivono nella stessa chiave `background-color` di tipo
`(dddd)`: RGB dal color picker, alpha dallo slider. Da riga di comando:

```bash
SCHEMA=org.gnome.shell.extensions.blur-my-shell.popup
gsettings set $SCHEMA custom-background true
# blu notte al 35% di opacità
gsettings set $SCHEMA background-color '(0.06, 0.09, 0.20, 0.35)'
```

**Come funziona.** Il colore viene applicato come dichiarazione *inline* su ogni
superficie blurrata, non via CSS. È l'unico modo per battere le regole
`background: … !important` dello stylesheet: St accoda le dichiarazioni inline
dopo quelle risolte dai fogli di stile — importanza inclusa — e tiene l'ultima
che incontra (`ensure_properties` + `_st_theme_node_ensure_background` in
`gnome-shell/src/st/st-theme-node.c`).

Lo stile selezionato nel menu **Background style** resta attivo e continua a
tematizzare il *contenuto* dei popup (quick toggles, calendario, notifiche,
testo, scrollbar): è quello che tiene leggibile l'interno qualunque colore
scegli. Le due opzioni sono quindi ortogonali — scegli lo stile in base al
contrasto che vuoi per il testo, il colore in base all'estetica.

> **Limite noto:** ricevono il colore solo le superfici che ottengono un proprio
> blur (menù, quick settings, calendario, banner di notifica, OSD, switcher,
> dialoghi). Gli elementi annidati che upstream tinge a parte — i box dei
> sottomenù (`.popup-sub-menu > StBoxLayout`) e le singole notifiche in lista
> (`.message`) — restano sulla tinta fissa dello stile scelto.

### Superfici di altre estensioni (opt-in)

Backport di upstream [#1240](https://github.com/aunetx/blur-my-shell/pull/1240)
e [#1251](https://github.com/aunetx/blur-my-shell/pull/1251), più il supporto a
`clipboard-dialog` (Copyous) di `e39c7ba`. Patch:
`patches/BlurMyShell_popup_opt_in_surfaces.patch`.

Un'estensione aggiunge la classe **`bms-popup-blur-target`** a una sua
superficie (al più tardi quando il popup viene mostrato la prima volta) e BMS
la sfoca come un popup:

- il blur segue il `border-radius` della superficie stessa (letto dal theme
  node, quindi anche da uno stile inline), su tutti e quattro gli angoli e
  limitato a metà del lato corto — i raggi per tipo di popup non contano;
- con *Override background* la superficie prende solo lo sfondo dello stile
  scelto (non colore del testo né ombra); con *Custom color* prende il nostro
  colore inline, che viene riapplicato se l'estensione riscrive il suo stile
  inline (`notify::style`);
- BMS aggiunge **`bms-popup-blurred`** a ogni superficie che sfoca, così
  l'estensione può togliere il proprio vetro lì;
- dentro un menù le superfici iscritte vengono sfocate una per una e il menù
  perde il proprio sfondo (`bms-popup-blur-parent`) finché ce n'è almeno una;
- se l'estensione toglie la classe (o viene disabilitata) il blur sparisce e il
  popup genitore torna come prima.

Rispetto a upstream manca solo il collegamento ai "tipi di popup" spegnibili
singolarmente (#1236), che il nostro albero non ha.

### Menù delle applicazioni (Wayland e XWayland)

Backport di upstream [#1237](https://github.com/aunetx/blur-my-shell/pull/1237),
esteso ai client X11. Patch: `patches/BlurMyShell_application_menus.patch`.
Si attiva da **Applications → Blur menus**, con il suo **Menu corner radius**
(chiavi `blur-menus` e `menu-corner-radius` nello schema `applications`).

- **Quali finestre:** per i client Wayland i tipi `DROPDOWN_MENU` e
  `POPUP_MENU` (popover GTK, menù xdg_popup); per i client X11 via XWayland
  anche `MENU` e `COMBO`, cioè i menù override-redirect di Chromium/Electron con
  `--ozone-platform=x11` (Tabby, Claude Desktop, pCloud…) e dei toolkit più
  vecchi. Upstream invece si ferma ai client Wayland.
- **Regole:** un menù segue whitelist/blacklist della finestra a cui appartiene:
  la finestra radice (per i sottomenù), altrimenti il proprio WM_CLASS (che
  Chromium e GTK impostano uguale a quello dell'app), altrimenti la finestra
  con il focus, da cui il menù è stato aperto.
- **Blur:** sempre il blur dinamico nativo, anche in modalità statica, perché
  un menù sta sopra ad altre finestre. Intensità e luminosità sono **proprie dei
  menù**: **Menu sigma** e **Menu brightness** (chiavi `menu-sigma`, default 30,
  e `menu-brightness`, default 0.6), separate da quelle delle finestre e da
  quelle di Popups, che vale solo per i menù della Shell. Patch a parte:
  `patches/BlurMyShell_application_menus_sigma_brightness.patch` (il
  `DummyPipeline` accetta chiave e getter di sigma/brightness, come già per il
  raggio). L'attore va sotto alla superficie e ci resta anche quando XWayland
  la aggancia in ritardo (`child-added`).
- **Differenza da upstream:** upstream ritaglia il blur sulla forma esatta del
  menù con uno shader-maschera, ma funziona solo col suo nuovo backend, che
  sfoca una cattura dello sfondo. Il nostro `Shell.BlurEffect` legge il
  framebuffer e non si può mascherare con un effetto esterno: qui il blur copre
  il riquadro del menù con il raggio impostato. Sui popover GTK con la
  freccetta si vede quindi il blur anche nella striscia accanto alla freccia.
- Si vede solo se il menù è traslucido (tema GTK con alpha, o menù Electron con
  sfondo trasparente).
- **Opacità dei menù XWayland:** i menù nativi di Electron/Chromium hanno uno
  sfondo opaco che copre il blur. **Menu opacity** (chiave `menu-opacity`,
  25–255, default 255 = nessun effetto) rende trasparente la superficie del
  menù, testo compreso, come fa l'opacità delle finestre delle app. Vale solo
  per i menù dei client X11: i menù Wayland (popover GTK) prendono la
  trasparenza dal tema e restano invariati, così il testo non sbiadisce. Se il
  menù perde il blur (regole cambiate, opzione spenta) torna opaco. Patch:
  `patches/BlurMyShell_application_menus_opacity.patch`. Per Tabby c'è anche
  l'alternativa del plugin `tabby-glass-menu`, che disegna il menù in HTML con
  sfondo trasparente e testo pieno.

### Niente blur a schermo intero

Stessa opzione di upstream [#965](https://github.com/aunetx/blur-my-shell/pull/965)
(**Applications → Unblur when fullscreen**, chiave `unblur-when-fullscreen`),
riscritta in piccolo. Upstream la porta insieme a una riscrittura di tutta la
gestione di visibilità delle finestre, che qui toccherebbe le patch XWayland.

Con l'opzione attiva, una finestra a schermo intero perde il blur e torna
opaca al 100%, e li riprende quando esce dallo schermo intero (o quando
l'opzione viene spenta). Serve soprattutto per i video in Firefox.

Spesso a schermo intero mutter fa già *direct scanout*: manda la finestra
direttamente allo schermo saltando la composizione, e così salta anche
opacità e blur. Ma basta qualcosa sopra (notifiche, menù di sistema) per
tornare alla composizione e far ricomparire la trasparenza: l'opzione copre
anche quei casi.

### Angoli arrotondati fino alla fine della chiusura

Chiudendo una finestra (Tabby, per esempio) per un istante si vedevano gli
angoli squadrati. Il window manager emette `destroy` quando l'animazione di
chiusura **comincia**, e la finestra viene "unmanaged" nello stesso momento;
l'attore viene distrutto solo alla fine dell'animazione. Due patch gemelle:

- `patches/RoundedWindowCorners_keep_effect_while_closing.patch` (RWC, già
  nel tarball): su `destroy` RWC smette solo di seguire la finestra; effetto
  angoli e ombra restano finché l'attore non sparisce. L'ombra, legata già a
  scala/posizione, viene legata anche all'opacità, perché la chiusura è una
  dissolvenza.
- `patches/BlurMyShell_keep_blur_while_closing.patch` (BMS): su `unmanaging`
  il blur resta dentro l'attore della finestra (che lo distrugge con sé) e
  l'opacità non torna a 255; la pipeline viene rilasciata quando l'attore è
  distrutto. Prima la finestra diventava opaca e senza blur per tutta la
  chiusura.

---

### Bordo diverso per le finestre non attive (RWC)

Patch: `patches/RoundedWindowCorners_unfocused_border.patch` (già nel tarball).
RWC distingueva finestra attiva e non attiva solo per l'ombra; il bordo era un
colore unico passato allo shader. In **General**, sotto *Border color*:

- **Different border for inactive windows** (chiave `unfocused-border-enabled`,
  spenta di default) e **Inactive border color** (`unfocused-border-color`,
  RGBA 0–1): le finestre non attive usano quel colore, quella attiva il colore
  del bordo di sempre (o quello personalizzato per l'app);
- al cambio di focus RWC aggiorna ora anche il colore del bordo, non solo
  l'ombra (`refreshShadowAndBorder` → `updateBorderColor`), e **solo** quello:
  ricalcolare tutti gli uniform in quel momento rompeva le finestre appena
  aperte, che ricevono il focus quando l'attore è ancora 0x0 (`pixelStep` =
  1/0, lo shader non disegna più nulla e resta solo il blur di BMS);
- lo spessore resta uno solo: cambiarlo col focus farebbe "saltare" il
  contenuto, che il bordo copre dall'interno.

---

### Colore del bordo dallo sfondo (RWC + Hypr Paper)

Patch: `patches/RoundedWindowCorners_wallpaper_border_color.patch` (già nel
tarball, sopra quella del bordo delle finestre non attive).

- **Hypr Paper** (`~/Documents/projects/js/hypr-paper`) calcola, con il suo
  helper fuori dal compositor, il colore d'accento dello sfondo di ogni
  monitor (il gruppo di colore più vivace tra quelli presenti, ombre escluse)
  e lo salva nella chiave `monitor-colors`
  (`{"<w>x<h>@<x>,<y>": [r,g,b], "idx:<i>": [r,g,b]}`) a ogni cambio di
  sfondo, al cambio dei monitor e all'avvio;
- **RWC**, con **Border color from the wallpaper** (chiave `auto-border-color`,
  spenta di default) in General, dà a ogni finestra il colore del monitor su
  cui si trova (`utils/hypr_paper.js` carica lo schema di Hypr Paper dalla sua
  cartella); con il bordo diverso per le non attive, queste prendono lo stesso
  colore più scuro e semitrasparente. Il colore si aggiorna quando Hypr Paper
  lo cambia e quando una finestra passa a un altro monitor
  (`window-entered-monitor`). Senza Hypr Paper resta il colore di sempre;
- `borderColorFor()` in `manager/utils.js` decide il colore per tutti i casi;
  lo shader lo riceve già calcolato.

---

## Risincronizzare BMS da upstream

Quando esce una release nuova (o serve un master più recente):

```bash
git clone https://github.com/aunetx/blur-my-shell /tmp/bms-master
cd /tmp/bms-master && git rev-parse --short HEAD   # annota il commit nel README

# build "alla gnome-extensions pack", senza installare
OUT=/tmp/bms-build/blur-my-shell@aunetx
rm -rf /tmp/bms-build && mkdir -p "$OUT"
cp -r src/* "$OUT"/
cp metadata.json LICENSE "$OUT"/
cp -r resources/icons "$OUT"/icons
cp -r resources/ui "$OUT"/ui
mkdir -p "$OUT"/schemas && cp schemas/*.gschema.xml "$OUT"/schemas/
for po in po/*.po; do
    lang=$(basename "$po" .po)
    mkdir -p "$OUT/locale/$lang/LC_MESSAGES"
    msgfmt "$po" -o "$OUT/locale/$lang/LC_MESSAGES/blur-my-shell@aunetx.mo"
done

# riapplica la patch del colore di background dei popup, POI compila gli schemi
# (la patch aggiunge due chiavi allo gschema)
( cd "$OUT" && patch -p1 --forward < .../patches/BlurMyShell_popup_background_color.patch )
# opt-in delle superfici di altre estensioni (diff con prefisso a/blur-my-shell@aunetx/)
( cd "$OUT"/.. && patch -p1 --forward < .../patches/BlurMyShell_popup_opt_in_surfaces.patch )
glib-compile-schemas "$OUT"/schemas/

# blocca l'auto-update da extensions.gnome.org
sed -i 's/"version": [0-9]*/"version": 99/' "$OUT"/metadata.json

cd /tmp/bms-build && tar -czf .../extensions/blur-my-shell@aunetx.tar.gz \
    --sort=name --owner=0 --group=0 --numeric-owner --mtime='<data odierna>' \
    'blur-my-shell@aunetx'
```

Se la patch non si applica più pulita, rifalla a mano: tocca `keys.js`,
`schemas/*.gschema.xml`, `ui/popup.ui`, `preferences/popup.js` e
`components/popup/surface_{style,signals}.js`. Verifica poi che le chiavi ci
siano davvero nello gschema compilato:

```bash
GSETTINGS_SCHEMA_DIR="$OUT/schemas" gsettings list-keys \
    org.gnome.shell.extensions.blur-my-shell.popup | grep -E 'background-color|custom-background'
```

Dopo l'aggiornamento del tarball, ricontrolla che RWC serva ancora la patch:

```bash
grep -n "insert_child_at_index" /tmp/bms-master/src/conveniences/dummy_pipeline.js
grep -n "get_first_child" ~/.local/share/gnome-shell/extensions/rounded-window-corners@fxgn/manager/utils.js
```

Se BMS smettesse di inserire il blur actor in posizione 0, o se RWC passasse a
`get_last_child()`, la patch RWC diventerebbe superflua.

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

- La versione patchata ha suffisso `+patched1` (es. `50.1-0ubuntu1.2+patched1`).
  Attenzione: **non** la rende prioritaria per sempre. Regge finché l'archivio
  resta sulla stessa versione, ma il primo SRU successivo la supera:
  `50.1-0ubuntu1.1+patched1` è **minore** di `50.1-0ubuntu1.2` (dopo `0ubuntu1.`
  il confronto è numerico, `1` < `2`). Verifica con
  `dpkg --compare-versions A lt B`. È comportamento voluto: apt aggiorna, il
  pacchetto patchato viene sostituito, l'hook se ne accorge e ricostruisce.
- Lo script determina la versione da compilare **dall'archivio**
  (`apt-cache madison gnome-shell`, righe `Sources`), non dal pacchetto
  installato. Derivarla dall'installato era un bug: dopo un SRU la versione su
  cui era stata fatta l'ultima build sparisce dall'archivio e
  `apt-get source gnome-shell=<vecchia>` fallisce per sempre.
- I test di build (`meson test`) vengono saltati con `DEB_BUILD_OPTIONS=nocheck`
  perché richiedono una sessione D-Bus non disponibile in fase di build.
- BMS e RWC nel repo sono già pre-patchate per GNOME 50 e 51. Se viene rilasciata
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

### `apt-get source fallito per gnome-shell=<versione>`

Diagnosi in due comandi:

```bash
apt-cache madison gnome-shell        # quali versioni esistono in archivio
for f in /etc/apt/sources.list.d/*.sources; do
  printf '%-28s %s\n' "$(basename "$f")" "$(grep -h '^Types:' "$f" | tr '\n' ' ')"
done
```

**Caso 1 — la versione richiesta non è più in archivio.** È il caso più comune:
un SRU l'ha superata e Ubuntu tiene una sola versione per sorgente per suite.
Lo era anche nelle versioni vecchie dello script, che pinnavano la versione
derivandola dal pacchetto *installato*. Risolto: ora la versione da compilare
viene presa dalle righe `Sources` di `apt-cache madison`. Se ti capita con uno
script vecchio, aggiornalo da `scripts/` e rilancia.

**Caso 2 — deb-src non abilitato.** Su Ubuntu 24.04+ i repo usano il formato
**deb822**: non c'è nessuna riga `deb-src` da scommentare, le sorgenti si
abilitano aggiungendo `deb-src` alla riga `Types:` di `ubuntu.sources`.

```bash
sudo sed -i 's/^Types: deb$/Types: deb deb-src/' /etc/apt/sources.list.d/ubuntu.sources
sudo apt update
```

In entrambi i casi, per ripartire:

```bash
sudo rm -f /var/lib/gnome-blur-patch/failed
sudo ~/scripts/check-and-repatch-gnome.sh --rebuild --force
```

> `install.sh` salta del tutto la rebuild se gnome-shell risulta già patchato
> (`+patched1`). Per forzarla comunque: `bash install.sh --rebuild`.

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
