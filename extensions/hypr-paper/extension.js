// Hypr Paper — wallpaper picker stile Hyprland per GNOME Shell 48–51
// OPR Torino — Paolo Calosso

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import Graphene from 'gi://Graphene';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

import {animate, animateBuiltin, releaseMotion} from './motion.js';
import {EFFECTS, LAYOUTS, nameOf} from './catalog.js';
import {makeLayout, ROW_LAYOUTS} from './layouts.js';
import {addShape, isShaderEffect, transitionEffect} from './shaders.js';

const IMAGE_EXT = /\.(jpe?g|png|webp|bmp|gif|tiff?|avif|jxl|heic)$/i;
const THUMB_W = 480;            // risoluzione reale delle miniature (HiDPI)
const THUMB_H = 270;
const BIG_W = 800;              // a tutto schermo le anteprime sono più grandi
const BIG_H = 450;
const ANIM_MS = 260;

// Blur dietro al riquadro del picker: con la build di Blur my Shell che ha
// l'API opt-in (classe bms-popup-blur-target), lo sfoca BMS con le
// impostazioni dei popup e il raggio del riquadro; senza, si usa il blur
// nativo di GNOME con questi valori.
const BMS_UUID = 'blur-my-shell@aunetx';
const BMS_OPT_IN_CLASS = 'bms-popup-blur-target';
const OWN_BLUR_RADIUS = 30;
const OWN_BLUR_BRIGHTNESS = 0.75;

// ───────────────────────────── utilità ─────────────────────────────

function expandHome(p) {
    if (!p)
        return GLib.build_filenamev([GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) ?? GLib.get_home_dir(), 'Wallpapers']);
    return p.startsWith('~') ? GLib.get_home_dir() + p.slice(1) : p;
}

function mkdirp(path) {
    GLib.mkdir_with_parents(path, 0o755);
    return path;
}

function uriOf(path) {
    return Gio.File.new_for_path(path).get_uri();
}

function exists(path) {
    return GLib.file_test(path, GLib.FileTest.EXISTS);
}

// "#rgb", "#rrggbb", "#rrggbbaa", "rgb(...)", "rgba(...)" → [r, g, b, a]
function parseColor(str, fallback = [250, 189, 47, 1]) {
    const t = (str ?? '').trim();
    let m = t.match(/^#([0-9a-f]{3,8})$/i);
    if (m) {
        let h = m[1];
        if (h.length === 3 || h.length === 4)
            h = [...h].map(c => c + c).join('');
        if (h.length !== 6 && h.length !== 8)
            return fallback;
        const n = i => parseInt(h.slice(i, i + 2), 16);
        return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1];
    }
    m = t.match(/^rgba?\(([^)]+)\)$/i);
    if (m) {
        const p = m[1].split(',').map(x => parseFloat(x));
        if (p.length >= 3 && p.slice(0, 3).every(Number.isFinite))
            return [p[0], p[1], p[2], Number.isFinite(p[3]) ? p[3] : 1];
    }
    return fallback;
}

function css(c, alphaMul = 1) {
    const [r, g, b, a] = c;
    return `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${(a * alphaMul).toFixed(3)})`;
}

function isLight(c) {
    return 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2] > 150;
}

// Monitor ordinati da sinistra a destra (1 = il più a sinistra)
function sortedMonitors() {
    return [...Main.layoutManager.monitors].sort((a, b) => a.x - b.x || a.y - b.y);
}

function monKey(m) {
    return `${m.width}x${m.height}@${m.x},${m.y}`;
}

// ───────────────────────────── backend ─────────────────────────────

class WallpaperBackend {
    constructor(ext) {
        this._ext = ext;
        this._settings = ext.getSettings();
        this._bg = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
        this._ss = new Gio.Settings({schema_id: 'org.gnome.desktop.screensaver'});
        this.cacheDir = mkdirp(GLib.build_filenamev([GLib.get_user_cache_dir(), 'hypr-paper']));
        this.thumbDir = mkdirp(GLib.build_filenamev([this.cacheDir, 'thumbs']));
        this.dataDir = mkdirp(GLib.build_filenamev([GLib.get_user_data_dir(), 'hypr-paper']));
        this._helper = GLib.build_filenamev([ext.path, 'helper.js']);
        this._gjs = GLib.find_program_in_path('gjs') ?? '/usr/bin/gjs';
        this._composeId = 0;
    }

    get dir() {
        return expandHome(this._settings.get_string('wallpaper-dir'));
    }

    listImages() {
        const out = [];
        try {
            const dir = Gio.File.new_for_path(this.dir);
            const en = dir.enumerate_children('standard::name,standard::type,time::modified',
                Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = en.next_file(null))) {
                if (info.get_file_type() !== Gio.FileType.REGULAR)
                    continue;
                const name = info.get_name();
                if (!IMAGE_EXT.test(name))
                    continue;
                const path = GLib.build_filenamev([this.dir, name]);
                const mtime = info.get_attribute_uint64('time::modified');
                const hash = GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, `${path}:${mtime}`, -1);
                out.push({
                    name, path,
                    thumb: GLib.build_filenamev([this.thumbDir, `${hash}.jpg`]),
                    big: GLib.build_filenamev([this.thumbDir, `${hash}-big.jpg`]),
                });
            }
            en.close(null);
        } catch (e) {
            console.warn(`[hypr-paper] impossibile leggere ${this.dir}: ${e.message}`);
        }
        return out.sort((a, b) => a.name.localeCompare(b.name, undefined, {numeric: true}));
    }

    // key: 'thumb' (miniature) o 'big' (anteprime a tutto schermo)
    async makeThumbs(images, key = 'thumb') {
        const items = images.filter(i => !exists(i[key])).map(i => ({src: i.path, dest: i[key]}));
        const [width, height] = key === 'big' ? [BIG_W, BIG_H] : [THUMB_W, THUMB_H];
        if (items.length)
            await this._run({mode: 'thumbs', width, height, items});
    }

    _run(job) {
        return new Promise((resolve, reject) => {
            const jobFile = GLib.build_filenamev([this.cacheDir, `job-${GLib.uuid_string_random()}.json`]);
            GLib.file_set_contents(jobFile, JSON.stringify(job));
            let proc;
            try {
                proc = Gio.Subprocess.new([this._gjs, '-m', this._helper, jobFile],
                    Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
            } catch (e) {
                reject(e);
                return;
            }
            proc.communicate_utf8_async(null, null, (p, res) => {
                try {
                    Gio.File.new_for_path(jobFile).delete(null);
                } catch (_) {}
                try {
                    const [, stdout, stderr] = p.communicate_utf8_finish(res);
                    if (stderr)
                        console.warn(`[hypr-paper] helper: ${stderr.trim()}`);
                    p.get_successful() ? resolve(stdout) : reject(new Error(stderr));
                } catch (e) {
                    reject(e);
                }
            });
        });
    }

    // mappa { "1920x1080@0,0": path, "idx:0": path }
    get map() {
        try {
            return JSON.parse(this._settings.get_string('monitor-wallpapers'));
        } catch (_) {
            return {};
        }
    }

    set map(m) {
        this._settings.set_string('monitor-wallpapers', JSON.stringify(m));
    }

    currentFor(mon, idx) {
        const m = this.map;
        const p = m[monKey(mon)] ?? m[`idx:${idx}`];
        if (p && exists(p))
            return p;
        // fallback: sfondo attuale di GNOME (se non è un nostro composito)
        const uri = this._bg.get_string('picture-uri');
        try {
            const path = Gio.File.new_for_uri(uri).get_path();
            if (path && !path.startsWith(this.dataDir) && exists(path))
                return path;
        } catch (_) {}
        return null;
    }

    // target: indice nel vettore sortedMonitors(), oppure -1 = tutti
    async assign(path, target) {
        const mons = sortedMonitors();
        const map = this.map;
        mons.forEach((mon, i) => {
            if (target === -1 || target === i) {
                map[monKey(mon)] = path;
                map[`idx:${i}`] = path;
            }
        });
        this.map = map;
        await this.apply();
    }

    async apply() {
        try {
            await this._applyBackground();
        } finally {
            this.updateColors().catch(e => console.warn(`[hypr-paper] colori: ${e.message}`));
        }
    }

    // Colore d'accento dello sfondo di ogni monitor, in "monitor-colors"
    // ({"<monKey>": [r,g,b], "idx:<i>": [r,g,b]}): Rounded Window Corners,
    // Open Bar e Launchpad Search lo usano per i bordi. E la palette (fino a 8
    // colori) in "monitor-palettes", stesse chiavi, per tabby-hypr-palette.
    // Calcolati dall'helper, fuori dal compositor, e tenuti in cache per
    // immagine (le voci vecchie, solo accento, vengono ricalcolate).
    async updateColors() {
        const mons = sortedMonitors();
        const paths = mons.map((m, i) => this.currentFor(m, i));
        const cacheFile = GLib.build_filenamev([this.cacheDir, 'colors.json']);
        let cache = {};
        try {
            cache = JSON.parse(new TextDecoder().decode(GLib.file_get_contents(cacheFile)[1]));
        } catch (_) {}
        const keyOf = p => {
            try {
                const mt = Gio.File.new_for_path(p).query_info('time::modified', 0, null)
                    .get_attribute_uint64('time::modified');
                return `${p}:${mt}`;
            } catch (_) {
                return p;
            }
        };
        const complete = e => e && !Array.isArray(e) && Array.isArray(e.palette);
        const missing = [...new Set(paths.filter(p => p && !complete(cache[keyOf(p)])))];
        if (missing.length) {
            const stdout = await this._run({mode: 'colors', items: missing.map(src => ({src}))});
            const found = JSON.parse(stdout.trim().split('\n').pop() || '{}');
            for (const [src, entry] of Object.entries(found)) {
                if (entry?.accent)
                    cache[keyOf(src)] = entry;
            }
            GLib.file_set_contents(cacheFile, JSON.stringify(cache));
        }
        const out = {}, palettes = {};
        mons.forEach((m, i) => {
            const entry = paths[i] ? cache[keyOf(paths[i])] : null;
            if (!complete(entry))
                return;
            out[monKey(m)] = out[`idx:${i}`] = entry.accent;
            palettes[monKey(m)] = palettes[`idx:${i}`] = entry.palette;
        });
        const json = JSON.stringify(out);
        if (this._settings.get_string('monitor-colors') !== json)
            this._settings.set_string('monitor-colors', json);
        const pjson = JSON.stringify(palettes);
        if (this._settings.get_string('monitor-palettes') !== pjson)
            this._settings.set_string('monitor-palettes', pjson);
    }

    async _applyBackground() {
        const mons = sortedMonitors();
        const paths = mons.map((m, i) => this.currentFor(m, i));
        if (paths.some(p => !p))
            paths.forEach((p, i) => (paths[i] = p ?? paths.find(Boolean)));
        if (!paths[0])
            return;

        // stesso sfondo ovunque (o un monitor solo): niente composito
        if (mons.length === 1 || paths.every(p => p === paths[0])) {
            this._setBackground(paths[0], 'zoom');
            return;
        }

        const id = ++this._composeId;
        const scale = Math.max(...mons.map(m => m.geometry_scale ?? 1));
        const x0 = Math.min(...mons.map(m => m.x));
        const y0 = Math.min(...mons.map(m => m.y));
        const x1 = Math.max(...mons.map(m => m.x + m.width));
        const y1 = Math.max(...mons.map(m => m.y + m.height));
        const S = v => Math.round(v * scale);
        const out = GLib.build_filenamev([this.dataDir, `span-${Date.now()}.jpg`]);
        const job = {
            mode: 'compose',
            out,
            width: S(x1 - x0),
            height: S(y1 - y0),
            items: mons.map((m, i) => ({
                src: paths[i],
                x: S(m.x - x0), y: S(m.y - y0), w: S(m.width), h: S(m.height),
            })),
        };
        await this._run(job);
        if (id !== this._composeId)
            return; // superato da un'applicazione più recente
        this._setBackground(out, 'spanned');
        this._cleanupSpans(out);
    }

    _setBackground(path, options) {
        const uri = uriOf(path);
        this._bg.set_string('picture-options', options);
        this._bg.set_string('picture-uri', uri);
        this._bg.set_string('picture-uri-dark', uri);
        if (this._settings.get_boolean('apply-lockscreen')) {
            this._ss.set_string('picture-options', options);
            this._ss.set_string('picture-uri', uri);
        }
    }

    _cleanupSpans(keep) {
        // lascia un attimo a GNOME per caricare il nuovo file
        GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 5, () => {
            try {
                const en = Gio.File.new_for_path(this.dataDir).enumerate_children('standard::name', 0, null);
                let info;
                while ((info = en.next_file(null))) {
                    const n = info.get_name();
                    const p = GLib.build_filenamev([this.dataDir, n]);
                    if (n.startsWith('span-') && p !== keep)
                        Gio.File.new_for_path(p).delete(null);
                }
                en.close(null);
            } catch (_) {}
            return GLib.SOURCE_REMOVE;
        });
    }
}

// ───────────────────────────── picker UI ─────────────────────────────

class Picker {
    constructor(backend, settings, onClosed, onApply) {
        this._backend = backend;
        this._settings = settings;
        this._onClosed = onClosed;
        this._onApply = onApply ?? ((p, t) => backend.assign(p, t));
        this._radius = settings.get_int('corner-radius');
        this._hl = parseColor(settings.get_string('highlight-color'));
        this._borderW = settings.get_int('panel-border-width');
        this._borderC = parseColor(settings.get_string('panel-border-color'), [235, 219, 178, 0.10]);
        this._images = backend.listImages();
        this._mons = sortedMonitors();
        const cur = global.display.get_current_monitor();
        const ti = this._mons.findIndex(m => m.index === cur);
        this._target = this._mons.length > 1 ? Math.max(0, ti) : -1;
        this._sel = 0;
        this._closing = false;
        // dove agiscono le frecce: 'images' (carosello) o 'monitors' (mappa)
        this._zone = 'images';

        // seleziona lo sfondo attuale del monitor di destinazione
        const curPath = backend.currentFor(this._mons[Math.max(0, this._target)], Math.max(0, this._target));
        const found = this._images.findIndex(i => i.path === curPath);
        if (found >= 0)
            this._sel = found;

        this._build();
        this._open();
        this._loadThumbs();
    }

    _build() {
        this._root = new St.Widget({
            style_class: 'hp-overlay',
            reactive: true,
            x: 0, y: 0,
            width: global.stage.width,
            height: global.stage.height,
            opacity: 0,
        });
        this._root.connect('key-press-event', (_a, ev) => this._onKey(ev));
        this._root.connect('scroll-event', (_a, ev) => this._onScroll(ev));
        this._root.connect('button-press-event', (_a, ev) => {
            const src = ev.get_source();
            if (src === this._root || src === this._bin ||
                (this._full && src === this._panel && this._outsideThumbs(ev)))
                this.close();
            return Clutter.EVENT_PROPAGATE;
        });

        const area = Main.layoutManager.monitors[global.display.get_current_monitor()] ?? Main.layoutManager.primaryMonitor;
        this._area = area;
        this._bin = new St.Bin({
            x: area.x, y: area.y, width: area.width, height: area.height,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: true,
        });
        this._root.add_child(this._bin);
        this._buildPanel();
    }

    // Il riquadro o, a tutto schermo, un velo grande quanto il monitor, senza
    // bordo, angoli e ombra.
    _buildPanel() {
        const area = this._area;
        this._full = this._settings.get_string('picker-mode') === 'fullscreen';
        const background = `background-color: rgba(29, 32, 33, ${(this._settings.get_int('panel-opacity') / 100).toFixed(2)}); `;
        this._panel = new St.BoxLayout({
            style_class: 'hp-panel',
            orientation: Clutter.Orientation.VERTICAL,
            style: background + (this._full
                ? 'border-radius: 0; border-width: 0; box-shadow: none; padding: 32px 0 28px 0;'
                : `border-radius: ${this._radius + 10}px; ` +
                    (this._borderW > 0
                        ? `border: ${this._borderW}px solid ${css(this._borderC)};`
                        : 'border-width: 0px;')),
            reactive: true,
        });
        if (this._full)
            this._panel.set_size(area.width, area.height);
        this._bin.set_child(this._panel);
        this._applyPanelBlur();

        // intestazione
        const header = new St.BoxLayout({
            style_class: 'hp-header',
            style: this._full ? 'padding: 0 44px;' : null,
        });
        header.add_child(new St.Label({text: 'Sfondi', style_class: 'hp-title', y_align: Clutter.ActorAlign.CENTER}));
        this._modeLabel = new St.Label({style_class: 'hp-dim', y_align: Clutter.ActorAlign.CENTER});
        header.add_child(this._modeLabel);
        header.add_child(new St.Widget({x_expand: true}));
        this._dirLabel = new St.Label({text: this._backend.dir.replace(GLib.get_home_dir(), '~'), style_class: 'hp-dim', y_align: Clutter.ActorAlign.CENTER});
        header.add_child(this._dirLabel);
        this._panel.add_child(header);

        // mappa monitor
        this._panel.add_child(this._buildMonitorMap());

        // anteprime, nella disposizione scelta
        this._buildThumbs();

        // nome file + suggerimenti
        this._nameLabel = new St.Label({style_class: 'hp-name', x_align: Clutter.ActorAlign.CENTER});
        this._panel.add_child(this._nameLabel);
        this._panel.add_child(new St.Label({
            style_class: 'hp-hint',
            x_align: Clutter.ActorAlign.CENTER,
            text: this._mons.length > 1
                ? `←/→ scegli   ↑/↓ immagini / monitor   Invio applica   Tab / 1-9 monitor   0 tutti   R casuale   V stile   F ${this._full ? 'riquadro' : 'tutto schermo'}   E effetto   Esc chiudi`
                : `←/→ scegli   Invio applica   R casuale   V stile   F ${this._full ? 'riquadro' : 'tutto schermo'}   E effetto   Esc chiudi`,
        }));

        this._select(this._sel, false);
        this._refreshMonitors();
        this._refreshZone();
        this._refreshMode();
    }

    // Le anteprime nella disposizione scelta (layouts.js), al posto di quelle di prima.
    _buildThumbs() {
        const name = this._settings.get_string('picker-layout');
        const {width, height} = this._area;
        const rows = ROW_LAYOUTS.includes(name);
        this._tw = this._settings.get_int('thumb-width');
        // il resto: intestazione, mappa dei monitor, nome, suggerimenti
        let maxH = height * 0.9 - 340;
        if (this._full) {
            maxH = height - 340;
            // più grandi, ma le disposizioni a una riga devono starci in altezza
            this._tw = rows
                ? Math.round(this._tw * 1.2)
                : Math.round(Math.max(120, Math.min(this._tw * 1.8, width * 0.42, maxH / 1.45 * 16 / 9)));
        }
        this._th = Math.round(this._tw * 9 / 16);
        const layout = this._layout = makeLayout(name, {
            tw: this._tw, th: this._th, radius: this._radius,
            n: this._images.length,
            maxW: this._full && !rows ? width : Math.round(width * (this._full ? 0.94 : 0.86)),
            maxH: Math.max(this._th, maxH),
            full: this._full,
        });
        const old = this._viewport;
        this._viewport = new St.Widget({
            style_class: 'hp-viewport',
            width: layout.width,
            height: layout.height,
            clip_to_allocation: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            y_expand: this._full,
        });
        if (layout.perspective)
            this._viewport.set_child_transform(this._perspective(layout));
        this._strip = new St.Widget();
        this._viewport.add_child(this._strip);
        if (old) {
            this._panel.insert_child_above(this._viewport, old);
            old.destroy();
        } else {
            this._panel.add_child(this._viewport);
        }

        this._thumbs = this._images.map((_img, i) => {
            const at = layout.place(i, this._sel);
            const b = new St.Button({
                style_class: 'hp-thumb hp-thumb-loading',
                width: at.w,
                height: layout.itemH,
                x: at.x,
                y: at.y,
                pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
            });
            if (layout.shape)
                b.hpShape = addShape(b, layout.shape, layout);
            b.connect('clicked', () => {
                this._select(i);
                this._applySelected();
            });
            b.connect('notify::hover', () => {
                if (i === this._sel || this._closing)
                    return;
                const {opacity} = this._layout.place(i, this._sel);
                b.ease({opacity: b.hover ? Math.max(opacity, 230) : opacity, duration: 120});
                this._paintThumb(i);
            });
            this._strip.add_child(b);
            return b;
        });

        if (!this._images.length) {
            this._viewport.add_child(new St.Label({
                text: `Nessuna immagine in ${this._backend.dir}`,
                style_class: 'hp-empty',
                x: 20, y: Math.round(layout.height * 0.42),
            }));
        }
    }

    // Prospettiva col punto di fuga al centro della zona visibile. Quella di
    // Clutter ce l'ha al centro di tutti gli schermi: su un monitor laterale
    // le copertine sarebbero storte. La profondità poi si appiattisce (z ≈ 0)
    // perché Clutter non ne aggiunga altra.
    _perspective({width, height, perspective: d}) {
        const m = new Graphene.Matrix();
        const cx = width / 2, cy = height / 2;
        // vettori riga: p' = p · M, con w' = 1 - z/d
        m.init_from_float([
            1, 0, 0, 0,
            0, 1, 0, 0,
            -cx / d, -cy / d, 0.0001, -1 / d,
            0, 0, 0, 1,
        ]);
        return m;
    }

    // Entrata delle anteprime all'apertura (e quando si cambia disposizione),
    // in ordine di distanza da quella selezionata.
    _animateThumbs() {
        const kind = this._settings.get_string('thumb-animation');
        if (kind === 'none' || !St.Settings.get().enable_animations)
            return;
        const M = Clutter.AnimationMode;
        const {x: cx, y: cy} = this._layout.place(this._sel, this._sel);
        this._thumbs.forEach((b, i) => {
            const at = this._layout.place(i, this._sel);
            const dist = Math.hypot(at.x - cx, at.y - cy) / (this._tw * 0.6);
            const delay = Math.round(Math.min(dist, 9) * 38);
            const {opacity} = at;
            b.opacity = 0;
            b.ease({opacity, delay, duration: 260, mode: M.EASE_OUT_QUAD});
            switch (kind) {
            case 'cascade':
                b.translation_y = Math.round(this._layout.itemH * 0.6);
                b.ease({translation_y: 0, delay, duration: 480, mode: M.EASE_OUT_EXPO});
                break;
            case 'drop':
                b.translation_y = -Math.round(this._layout.itemH * 0.9);
                b.ease({translation_y: 0, delay, duration: 620, mode: M.EASE_OUT_BOUNCE});
                break;
            case 'spread':
                b.translation_x = cx - at.x;
                b.translation_y = cy - at.y;
                b.ease({translation_x: 0, translation_y: 0, duration: 560, mode: M.EASE_OUT_QUINT});
                break;
            }
        });
    }

    // Valore successivo di un'impostazione a scelta (tasti V ed E)
    _cycle(key, list, dir) {
        const i = list.findIndex(e => e[0] === this._settings.get_string(key));
        this._settings.set_string(key, list[(i + dir + list.length) % list.length][0]);
        this._refreshMode();
    }

    _refreshMode() {
        const layout = nameOf(LAYOUTS, this._settings.get_string('picker-layout'));
        const effect = nameOf(EFFECTS, this._settings.get_string('transition-effect'));
        this._modeLabel.text = `Stile: ${layout}   ·   Effetto: ${effect}`;
    }

    _cycleLayout(dir) {
        this._cycle('picker-layout', LAYOUTS, dir);
        this._buildThumbs();
        this._select(this._sel, false);
        this._animateThumbs();
    }

    // Riquadro ↔ tutto schermo, senza chiudere il picker
    _toggleMode() {
        this._openAnim?.stop();
        this._openAnim = null;
        this._settings.set_string('picker-mode', this._full ? 'window' : 'fullscreen');
        this._panel.destroy();
        this._viewport = null;
        this._buildPanel();
        this._openPanel();
        this._loadThumbs();
    }

    // A tutto schermo il riquadro copre tutto: si chiude cliccando sopra o
    // sotto le anteprime, non negli spazi tra l'una e l'altra.
    _outsideThumbs(ev) {
        const [, y] = ev.get_coords();
        const [, top] = this._viewport.get_transformed_position();
        return y < top || y > top + this._viewport.height;
    }

    // Una riga su o giù nelle disposizioni a righe; false se non ce n'è un'altra.
    _moveRow(dir) {
        const {cols} = this._layout;
        const n = this._images.length;
        if (!cols || !n)
            return false;
        const row = Math.floor(this._sel / cols) + dir;
        if (row < 0 || row > Math.floor((n - 1) / cols))
            return false;
        this._select(Math.min(n - 1, this._sel + dir * cols));
        return true;
    }

    // ↑ porta le frecce sulla mappa dei monitor, ↓ le riporta sul carosello.
    // La zona attiva ha l'evidenziazione piena, l'altra attenuata.
    _setZone(zone) {
        if (zone === 'monitors' && this._mons.length < 2)
            return;
        if (this._zone === zone)
            return;
        this._zone = zone;
        this._refreshZone();
    }

    _refreshZone() {
        const r = Math.max(4, Math.round(this._radius / 2.5)) + 8;
        if (this._monBar) {
            this._monBar.style = this._zone === 'monitors'
                ? `background-color: ${css(this._hl, 0.10)}; border-radius: ${r}px; padding: 6px 10px;`
                : 'padding: 6px 10px;';
        }
        this._thumbs.forEach((_b, i) => this._paintThumb(i));
        this._refreshMonitors();
    }

    // ←/→ sulla mappa: monitor 1 → 2 → 3 → Tutti → 1 …
    _moveTarget(dir) {
        const seq = [...this._mons.keys(), -1];
        const pos = Math.max(0, seq.indexOf(this._target));
        this._setTarget(seq[(pos + dir + seq.length) % seq.length]);
    }

    // Riquadro semitrasparente con il blur dietro (non tutto lo schermo).
    _applyPanelBlur() {
        if (!this._settings.get_boolean('blur-background'))
            return;
        const bms = Main.extensionManager.lookup(BMS_UUID);
        const bmsActive = bms?.state === (ExtensionState.ACTIVE ?? ExtensionState.ENABLED);
        if (bmsActive && this._settings.get_boolean('blur-with-bms')) {
            this._panel.add_style_class_name(BMS_OPT_IN_CLASS);
            return;
        }
        const effect = new Shell.BlurEffect({
            mode: Shell.BlurMode.BACKGROUND,
            radius: OWN_BLUR_RADIUS,
            brightness: OWN_BLUR_BRIGHTNESS,
        });
        // gnome-shell patchato (blur-my-rounded-window-corners): angoli del blur
        // uguali a quelli del riquadro; su quello di serie la proprietà non c'è
        if ('corner_radius' in effect)
            effect.corner_radius = this._radius + 10;
        this._panel.add_effect_with_name('hp-blur', effect);
    }

    _buildMonitorMap() {
        const box = new St.BoxLayout({style_class: 'hp-monbar', x_align: Clutter.ActorAlign.CENTER});
        this._monBar = box;
        const mons = this._mons;
        const x0 = Math.min(...mons.map(m => m.x)), y0 = Math.min(...mons.map(m => m.y));
        const bw = Math.max(...mons.map(m => m.x + m.width)) - x0;
        const bh = Math.max(...mons.map(m => m.y + m.height)) - y0;
        const k = Math.min(520 / bw, 120 / bh);
        const map = new St.Widget({width: Math.round(bw * k), height: Math.round(bh * k)});
        const r = Math.max(4, Math.round(this._radius / 2.5));

        this._monButtons = mons.map((m, i) => {
            const b = new St.Button({
                style_class: 'hp-mon',
                x: Math.round((m.x - x0) * k) + 3,
                y: Math.round((m.y - y0) * k) + 3,
                width: Math.round(m.width * k) - 6,
                height: Math.round(m.height * k) - 6,
                style: `border-radius: ${r}px;`,
            });
            b.set_child(new St.Label({
                text: `${i + 1}`,
                style_class: 'hp-mon-num',
                x_align: Clutter.ActorAlign.START,
                y_align: Clutter.ActorAlign.END,
            }));
            b.connect('clicked', () => {
                this._setTarget(i);
                this._setZone('monitors');
            });
            map.add_child(b);
            return b;
        });
        box.add_child(map);

        this._allButton = new St.Button({
            style_class: 'hp-all',
            label: 'Tutti',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._allButton.connect('clicked', () => {
            this._setTarget(-1);
            this._setZone('monitors');
        });
        box.add_child(this._allButton);
        return box;
    }

    _thumbStyle(path, extra = '') {
        const thumb = this._images.find(i => i.path === path)?.thumb;
        const src = thumb && exists(thumb) ? thumb : null;
        return src ? `background-image: url("${uriOf(src)}"); ${extra}` : extra;
    }

    _refreshMonitors() {
        const r = Math.max(4, Math.round(this._radius / 2.5));
        const preview = this._images[this._sel]?.path;
        this._monButtons.forEach((b, i) => {
            const active = this._target === -1 || this._target === i;
            const path = active && preview ? preview : this._backend.currentFor(this._mons[i], i);
            let style = `border-radius: ${r}px;`;
            if (active && this._zone === 'monitors')
                style += ` border-color: ${css(this._hl)};`;
            else if (active)
                style += ` border-color: ${css(this._hl, 0.7)};`;
            if (path) {
                const img = this._images.find(x => x.path === path);
                const src = img && exists(img.thumb) ? img.thumb : path;
                style = `background-image: url("${uriOf(src)}"); ${style}`;
            }
            b.style = style;
            active ? b.add_style_pseudo_class('checked') : b.remove_style_pseudo_class('checked');
        });
        if (this._target === -1) {
            this._allButton.add_style_pseudo_class('checked');
            this._allButton.style = `background-color: ${css(this._hl)}; color: ${isLight(this._hl) ? '#1d2021' : '#ebdbb2'};`;
        } else {
            this._allButton.remove_style_pseudo_class('checked');
            this._allButton.style = null;
        }
    }

    _setTarget(t) {
        this._target = t;
        this._refreshMonitors();
    }

    _select(i, animate = true) {
        const n = this._images.length;
        if (!n)
            return;
        this._sel = (i + n) % n;
        const dur = animate ? ANIM_MS : 0;
        const mode = Clutter.AnimationMode.EASE_OUT_QUINT;
        const {x, y} = this._layout.scroll(this._sel);
        this._strip.ease({translation_x: x, translation_y: y, duration: dur, mode});
        this._thumbs.forEach((b, j) => {
            const on = j === this._sel;
            on ? b.add_style_pseudo_class('checked') : b.remove_style_pseudo_class('checked');
            this._paintThumb(j);
            const at = this._layout.place(j, this._sel);
            b.ease({
                x: at.x,
                width: at.w,
                scale_x: at.scale,
                scale_y: at.scale,
                rotation_angle_y: at.rot,
                opacity: at.opacity,
                duration: dur,
                mode,
            });
        });
        if (this._layout.perspective) {
            // le copertine più vicine a quella scelta stanno davanti
            this._thumbs.map((b, j) => [Math.abs(j - this._sel), b])
                .sort((a, b) => b[0] - a[0])
                .forEach(([, b]) => this._strip.set_child_above_sibling(b, null));
        } else {
            this._strip.set_child_above_sibling(this._thumbs[this._sel], null);
        }
        this._nameLabel.text = this._images[this._sel].name;
        this._refreshMonitors();
    }

    _paintThumb(i) {
        const b = this._thumbs[i];
        const img = this._images[i];
        if (!b || !img)
            return;
        let border = null;
        if (i === this._sel)
            border = this._zone === 'monitors' ? 0.45 : 1;
        else if (b.hover)
            border = 0.55;
        // con una sagoma il bordo lo disegna lo shader, non il CSS
        let st = b.hpShape ? 'border-width: 0; border-radius: 0;' : `border-radius: ${this._radius}px;`;
        if (img.ready) {
            b.remove_style_class_name('hp-thumb-loading');
            st = `background-image: url("${uriOf(img.shown)}"); ${st}`;
        }
        if (b.hpShape) {
            const [r, g, bl, a] = this._hl;
            b.hpShape.setUniforms({
                border: [border === null ? 0 : 3],
                border_color: [r / 255, g / 255, bl / 255, a * (border ?? 0)],
            });
        } else if (border !== null) {
            st += ` border-color: ${css(this._hl, border)};`;
        }
        b.style = st;
    }

    async _loadThumbs() {
        const paint = () => {
            this._images.forEach((img, i) => {
                // finché la versione grande non c'è si mostra la miniatura
                img.shown = this._full && exists(img.big) ? img.big : img.thumb;
                img.ready = exists(img.shown);
                this._paintThumb(i);
            });
            this._refreshMonitors();
        };
        paint();
        try {
            await this._backend.makeThumbs(this._images);
            if (this._full && !this._closing) {
                paint();
                await this._backend.makeThumbs(this._images, 'big');
            }
        } catch (e) {
            console.warn(`[hypr-paper] miniature: ${e.message}`);
        }
        if (!this._closing)
            paint();
    }

    async _applySelected() {
        const img = this._images[this._sel];
        if (!img)
            return;
        const target = this._target;
        this.close();
        try {
            await this._onApply(img.path, target);
        } catch (e) {
            Main.notifyError('Hypr Paper', `Impossibile applicare lo sfondo: ${e.message}`);
        }
    }

    _onKey(ev) {
        const s = ev.get_key_symbol();
        const shift = (ev.get_state() & Clutter.ModifierType.SHIFT_MASK) !== 0;
        switch (s) {
        case Clutter.KEY_Escape:
            this.close();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Left: case Clutter.KEY_h: case Clutter.KEY_a:
            if (this._zone === 'monitors')
                this._moveTarget(-1);
            else
                this._select(this._sel - 1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Right: case Clutter.KEY_l: case Clutter.KEY_d:
            if (this._zone === 'monitors')
                this._moveTarget(1);
            else
                this._select(this._sel + 1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Up: case Clutter.KEY_k: case Clutter.KEY_w:
            if (this._zone === 'monitors' || !this._moveRow(-1))
                this._setZone('monitors');
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Down: case Clutter.KEY_j: case Clutter.KEY_s:
            if (this._zone === 'images')
                this._moveRow(1);
            else
                this._setZone('images');
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Home:
            this._select(0);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_End:
            this._select(this._images.length - 1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Return: case Clutter.KEY_KP_Enter: case Clutter.KEY_space:
            this._applySelected();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Tab: case Clutter.KEY_ISO_Left_Tab:
            // cicla: monitor 1 → 2 → 3 → tutti → 1 …
            this._moveTarget(shift || s === Clutter.KEY_ISO_Left_Tab ? -1 : 1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_0: case Clutter.KEY_KP_0:
            this._setTarget(-1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_r: case Clutter.KEY_R:
            if (this._images.length > 1)
                this._select(Math.floor(Math.random() * this._images.length));
            return Clutter.EVENT_STOP;
        case Clutter.KEY_v: case Clutter.KEY_V:
            this._cycleLayout(shift ? -1 : 1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_f: case Clutter.KEY_F:
            this._toggleMode();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_e: case Clutter.KEY_E:
            this._cycle('transition-effect', EFFECTS, shift ? -1 : 1);
            return Clutter.EVENT_STOP;
        }
        if (s >= Clutter.KEY_1 && s <= Clutter.KEY_9) {
            const i = s - Clutter.KEY_1;
            if (i < this._mons.length)
                this._setTarget(i);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _onScroll(ev) {
        const d = ev.get_scroll_direction();
        if (d === Clutter.ScrollDirection.UP || d === Clutter.ScrollDirection.LEFT)
            this._select(this._sel - 1);
        else if (d === Clutter.ScrollDirection.DOWN || d === Clutter.ScrollDirection.RIGHT)
            this._select(this._sel + 1);
        else if (d === Clutter.ScrollDirection.SMOOTH) {
            const [dx, dy] = ev.get_scroll_delta();
            this._scrollAcc = (this._scrollAcc ?? 0) + (Math.abs(dx) > Math.abs(dy) ? dx : dy);
            if (Math.abs(this._scrollAcc) >= 1) {
                this._select(this._sel + Math.sign(this._scrollAcc));
                this._scrollAcc = 0;
            }
        }
        return Clutter.EVENT_STOP;
    }

    _open() {
        Main.layoutManager.uiGroup.add_child(this._root);
        this._grab = Main.pushModal(this._root, {actionMode: Shell.ActionMode.SYSTEM_MODAL});
        this._root.grab_key_focus();
        this._root.ease({opacity: 255, duration: 180, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        this._openPanel();
    }

    _openPanel() {
        this._animateThumbs();
        this._openAnim = this._animatePanel('open');
        if (this._openAnim)
            return;
        this._panel.set_pivot_point(0.5, 0.5);
        this._panel.scale_x = this._panel.scale_y = 0.94;
        this._panel.ease({scale_x: 1, scale_y: 1, duration: 260, mode: Clutter.AnimationMode.EASE_OUT_BACK});
    }

    // L'animazione scelta nelle preferenze; con "auto" quella di Hypr Motion, se
    // attiva (stile, durata e curva delle finestre). null: resta quella classica.
    _animatePanel(kind, onDone = null) {
        const style = this._settings.get_string('picker-animation');
        return style === 'auto'
            ? animate(this._panel, this._area, kind, onDone)
            : animateBuiltin(this._panel, this._area, style, kind, onDone);
    }

    close() {
        if (this._closing)
            return;
        this._closing = true;
        this._openAnim?.stop();
        this._openAnim = null;
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
        // il velo scuro sfuma nello stesso tempo del riquadro
        this._closeAnim = this._animatePanel('close', () => this._finishClose());
        if (this._closeAnim) {
            this._root.ease({opacity: 0, duration: this._closeAnim.duration, mode: Clutter.AnimationMode.EASE_IN_CUBIC});
            return;
        }
        this._panel.ease({scale_x: 0.96, scale_y: 0.96, duration: 160, mode: Clutter.AnimationMode.EASE_IN_QUAD});
        this._root.ease({
            opacity: 0,
            duration: 160,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onStopped: () => this._finishClose(),
        });
    }

    _finishClose() {
        this._closeAnim = null;
        if (!this._root)
            return;
        const root = this._root;
        this._root = null;
        root.destroy();
        this._onClosed?.();
    }

    destroyNow() {
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
        this._closing = true;
        this._openAnim?.stop();
        this._openAnim = null;
        // una chiusura in corso finisce subito (e distrugge il pannello)
        this._closeAnim?.stop();
        this._closeAnim = null;
        // prima null: l'ease della chiusura classica, fermato dal destroy, non deve distruggerlo di nuovo
        const root = this._root;
        this._root = null;
        root?.destroy();
    }
}

// ───────────────────────── effetto di comparsa ─────────────────────────
//
// L'immagine scelta compare sopra lo sfondo attuale (sotto le finestre),
// poi si imposta davvero lo sfondo: GNOME fa la sua dissolvenza "sotto"
// il livello dell'effetto, che infine sparisce senza stacchi.

const GNOME_FADE_MS = 1200;     // background.js dissolve in ~1 s

class WallpaperFx {
    constructor(backend, settings) {
        this._backend = backend;
        this._settings = settings;
        this._fxDir = mkdirp(GLib.build_filenamev([backend.cacheDir, 'fx']));
        this._layers = new Set();
        this._timeouts = new Set();
        this._queue = Promise.resolve();
        this._alive = true;
    }

    // serializza le applicazioni: una alla volta, nell'ordine
    apply(path, target) {
        const run = this._queue.then(() => this._run(path, target));
        this._queue = run.catch(() => {});
        return run;
    }

    destroy() {
        this._alive = false;
        this._timeouts.forEach(id => GLib.source_remove(id));
        this._timeouts.clear();
        [...this._layers].forEach(l => l.destroy());
        this._layers.clear();
    }

    _wait(ms) {
        return new Promise(resolve => {
            const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                this._timeouts.delete(id);
                resolve();
                return GLib.SOURCE_REMOVE;
            });
            this._timeouts.add(id);
        });
    }

    async _run(path, target) {
        let effect = this._settings.get_string('transition-effect');
        if (effect === 'random') {
            const all = EFFECTS.map(e => e[0]).filter(e => e !== 'none' && e !== 'random' && e !== this._lastRandom);
            effect = this._lastRandom = all[Math.floor(Math.random() * all.length)];
        }
        const pointer = global.get_pointer();   // subito: poi il mouse si sposta
        const dur = this._settings.get_int('transition-duration');
        const group = Main.layoutManager._backgroundGroup;
        const mons = sortedMonitors();
        const targets = mons.map((m, i) => ({m, i})).filter(({i}) => target === -1 || target === i);

        if (effect === 'none' || !group || !targets.length) {
            await this._backend.assign(path, target);
            return;
        }

        // prepara (nell'helper, fuori dal compositor) un'immagine a misura di monitor
        let mtime = 0;
        try {
            mtime = Gio.File.new_for_path(path).query_info('time::modified', 0, null)
                .get_attribute_uint64('time::modified');
        } catch (_) {}
        const items = [];
        const jobs = targets.map(({m}) => {
            const sc = m.geometry_scale ?? 1;
            const w = Math.round(m.width * sc), h = Math.round(m.height * sc);
            const hash = GLib.compute_checksum_for_string(GLib.ChecksumType.MD5, `${path}:${mtime}:${w}x${h}`, -1);
            const dest = GLib.build_filenamev([this._fxDir, `${hash}.jpg`]);
            if (!exists(dest) && !items.some(x => x.dest === dest))
                items.push({src: path, dest, w, h});
            return {m, dest};
        });
        if (items.length) {
            try {
                await this._backend._run({mode: 'covers', items});
            } catch (e) {
                console.warn(`[hypr-paper] effetto: ${e.message}`);
            }
        }
        if (!this._alive)
            return;

        const ready = jobs.filter(j => exists(j.dest));
        if (!ready.length) {
            await this._backend.assign(path, target);
            return;
        }

        const layers = ready.map((j, k) => this._play(group, j, effect, dur, k * 90, pointer));
        await Promise.all(layers.map(l => l.done));
        if (!this._alive)
            return;

        try {
            await this._backend.assign(path, target);
        } finally {
            if (this._alive)
                await this._wait(GNOME_FADE_MS);
            layers.forEach(({actor}) => {
                if (!this._layers.has(actor))
                    return;
                actor.ease({
                    opacity: 0,
                    duration: 300,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onStopped: () => actor.destroy(),
                });
            });
            this._cleanup(new Set(ready.map(j => j.dest)));
        }
    }

    // Punto di partenza sul monitor, da 0 a 1 nelle due direzioni
    _origin(m, [px, py]) {
        const clamp = v => Math.max(0, Math.min(1, v));
        const where = this._settings.get_string('transition-origin');
        switch (where) {
        case 'cursor':
            return [clamp((px - m.x) / m.width), clamp((py - m.y) / m.height)];
        case 'random':
            return [Math.random(), Math.random()];
        case 'center':
            return [0.5, 0.5];
        default:
            return [where.endsWith('right') ? 1 : 0, where.startsWith('bottom') ? 1 : 0];
        }
    }

    // Fa scorrere `progress` da 0 a 1 nello shader; onDone arriva sempre, una volta sola.
    _runShader(actor, m, effect, dur, delay, pointer, onDone) {
        const shader = transitionEffect(effect, {
            width: m.width, height: m.height,
            origin: this._origin(m, pointer),
            angle: this._settings.get_int('transition-angle'),
            seed: Math.random() * 10,
        });
        actor.add_effect_with_name('hp-transition', shader);
        const timeline = new Clutter.Timeline({
            actor, duration: dur, delay,
            progress_mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
        });
        let safetyId = 0;
        let done = false;
        const finish = destroyed => {
            if (done)
                return;
            done = true;
            if (safetyId) {
                GLib.source_remove(safetyId);
                this._timeouts.delete(safetyId);
            }
            timeline.stop();
            if (!destroyed)
                actor.remove_effect(shader);
            onDone();
        };
        timeline.connect('new-frame', () => {
            if (!done)
                shader.setUniforms({progress: [timeline.get_progress()]});
        });
        timeline.connect('completed', () => finish(false));
        actor.connect('destroy', () => finish(true));
        // schermo spento o senza fotogrammi: lo sfondo si applica lo stesso
        safetyId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, dur + delay + 1000, () => {
            this._timeouts.delete(safetyId);
            safetyId = 0;
            finish(false);
            return GLib.SOURCE_REMOVE;
        });
        this._timeouts.add(safetyId);
        timeline.start();
    }

    _play(group, {m, dest}, effect, dur, delay, pointer) {
        const clip = new St.Widget({
            x: m.x, y: m.y, width: m.width, height: m.height,
            clip_to_allocation: true,
        });
        const img = new St.Widget({
            width: m.width, height: m.height,
            style: `background-image: url("${uriOf(dest)}"); background-size: cover;`,
            pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
        });
        clip.add_child(img);
        group.add_child(clip);      // in cima agli sfondi, sotto le finestre
        this._layers.add(clip);
        clip.connect('destroy', () => this._layers.delete(clip));

        const done = new Promise(resolve => {
            if (isShaderEffect(effect) && St.Settings.get().enable_animations) {
                this._runShader(img, m, effect, dur, delay, pointer, resolve);
                return;
            }
            const base = {duration: dur, delay, onStopped: () => resolve()};
            switch (effect) {
            case 'fade':
                img.opacity = 0;
                img.ease({...base, opacity: 255, mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD});
                break;
            case 'wipe':
                clip.width = 0;
                clip.ease({...base, width: m.width, mode: Clutter.AnimationMode.EASE_IN_OUT_CUBIC});
                break;
            case 'center': {
                const mode = Clutter.AnimationMode.EASE_IN_OUT_CUBIC;
                clip.x = m.x + Math.round(m.width / 2);
                clip.width = 0;
                img.translation_x = -Math.round(m.width / 2);
                img.ease({translation_x: 0, duration: dur, delay, mode});
                clip.ease({...base, x: m.x, width: m.width, mode});
                break;
            }
            default: // zoom
                img.opacity = 0;
                img.scale_x = img.scale_y = 1.12;
                img.ease({...base, opacity: 255, scale_x: 1, scale_y: 1, mode: Clutter.AnimationMode.EASE_OUT_EXPO});
            }
        });
        return {actor: clip, done};
    }

    _cleanup(keep) {
        try {
            const en = Gio.File.new_for_path(this._fxDir).enumerate_children('standard::name', 0, null);
            let info;
            while ((info = en.next_file(null))) {
                const p = GLib.build_filenamev([this._fxDir, info.get_name()]);
                if (!keep.has(p))
                    Gio.File.new_for_path(p).delete(null);
            }
            en.close(null);
        } catch (_) {}
    }
}

// ───────────────────────── colore della finestra attiva ─────────────────────────
//
// "focus-color" ([r,g,b] in JSON, o '' se non c'è) è il colore d'accento del
// monitor su cui sta la finestra attiva. Serve alle app che su Wayland non
// sanno su quale monitor si trovano (Firefox: window.screen dà sempre 0,0):
// quando hanno il focus prendono questo. Scritto solo quando cambia.

class FocusColor {
    constructor(settings) {
        this._settings = settings;
        this._win = null;
        this._winIds = [];
        this._timeout = 0;
        this._focusId = global.display.connect('notify::focus-window', () => this._track());
        this._colorsId = settings.connect('changed::monitor-colors', () => this._update());
        this._track();
    }

    _untrack() {
        if (this._win)
            this._winIds.forEach(id => this._win.disconnect(id));
        this._win = null;
        this._winIds = [];
    }

    _track() {
        this._untrack();
        const win = global.display.focus_window;
        if (win) {
            this._win = win;
            // spostata (anche su un altro monitor) o chiusa
            this._winIds = [
                win.connect('position-changed', () => this._schedule()),
                win.connect('unmanaged', () => this._untrack()),
            ];
        }
        this._update();
    }

    _schedule() {
        if (this._timeout)
            GLib.source_remove(this._timeout);
        this._timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            this._timeout = 0;
            this._update();
            return GLib.SOURCE_REMOVE;
        });
    }

    _update() {
        let value = '';
        const index = this._win?.get_monitor() ?? -1;
        const mon = Main.layoutManager.monitors[index];
        if (mon) {
            let colors = {};
            try {
                colors = JSON.parse(this._settings.get_string('monitor-colors')) || {};
            } catch (_) {}
            const rgb = colors[monKey(mon)] ?? colors[`idx:${sortedMonitors().indexOf(mon)}`];
            if (Array.isArray(rgb))
                value = JSON.stringify(rgb);
        }
        if (!value)
            return; // finestra assente (desktop, panoramica): resta l'ultimo
        if (this._settings.get_string('focus-color') !== value)
            this._settings.set_string('focus-color', value);
    }

    destroy() {
        this._untrack();
        if (this._timeout)
            GLib.source_remove(this._timeout);
        global.display.disconnect(this._focusId);
        this._settings.disconnect(this._colorsId);
    }
}

// ───────────────────────── colore d'accento del tema GTK ─────────────────────────
//
// Il tema vince_mag-dark-gruvbox usa @hypr_accent al posto di #83a598 (switch,
// selezioni, focus, ...) e lo legge da "hypr-accent.css", importato accanto al
// suo gtk.css. Qui lo si riscrive col colore di "focus-color" (il monitor della
// finestra attiva, quasi sempre quello dove si aprirà la prossima app) o, se
// manca, del primo monitor. Si scrive solo nelle cartelle il cui gtk.css
// importa il file. GTK legge il CSS all'avvio: le app già aperte prendono il
// colore nuovo quando vengono riaperte.

const GTK_ACCENT_FILE = 'hypr-accent.css';

class GtkAccent {
    constructor(settings) {
        this._settings = settings;
        this._timeout = 0;
        this._dirs = null;
        this._ids = ['focus-color', 'monitor-colors'].map(key =>
            settings.connect(`changed::${key}`, () => this._schedule()));
        try {
            this._iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
            this._ifaceId = this._iface.connect('changed::gtk-theme', () => {
                this._dirs = null;
                this._schedule();
            });
        } catch (_) {
            this._iface = null;
        }
        this._schedule();
    }

    _schedule() {
        if (this._timeout)
            GLib.source_remove(this._timeout);
        this._timeout = GLib.timeout_add(GLib.PRIORITY_LOW, 500, () => {
            this._timeout = 0;
            try {
                this._write();
            } catch (e) {
                console.warn(`[hypr-paper] tema GTK: ${e.message}`);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _color() {
        const valid = rgb => Array.isArray(rgb) && rgb.length >= 3;
        let rgb = null;
        try {
            rgb = JSON.parse(this._settings.get_string('focus-color') || 'null');
        } catch (_) {}
        if (!valid(rgb)) {
            try {
                rgb = (JSON.parse(this._settings.get_string('monitor-colors')) || {})['idx:0'];
            } catch (_) {}
        }
        if (!valid(rgb))
            return null;
        return rgb.slice(0, 3).map(v => Math.round(Math.max(0, Math.min(255, Number(v) || 0))));
    }

    // cartelle gtk-3.0/gtk-4.0 (config utente e tema attivo) che importano il file
    _findDirs() {
        const theme = this._iface?.get_string('gtk-theme') ?? '';
        const dirs = [];
        for (const ver of ['gtk-3.0', 'gtk-4.0']) {
            const cands = [GLib.build_filenamev([GLib.get_user_config_dir(), ver])];
            if (theme) {
                cands.push(GLib.build_filenamev([GLib.get_home_dir(), '.themes', theme, ver]));
                cands.push(GLib.build_filenamev([GLib.get_user_data_dir(), 'themes', theme, ver]));
            }
            for (const dir of cands) {
                const imports = ['gtk.css', 'gtk-dark.css'].some(name => {
                    try {
                        const [, bytes] = GLib.file_get_contents(GLib.build_filenamev([dir, name]));
                        return new TextDecoder().decode(bytes).includes(GTK_ACCENT_FILE);
                    } catch (_) {
                        return false;
                    }
                });
                if (imports && !dirs.includes(dir))
                    dirs.push(dir);
            }
        }
        return dirs;
    }

    _write() {
        const rgb = this._color();
        if (!rgb)
            return;
        this._dirs ??= this._findDirs();
        const text = '/* Scritto da Hypr Paper: colore d\'accento dello sfondo. */\n' +
            `@define-color hypr_accent rgb(${rgb.join(', ')});\n`;
        for (const dir of this._dirs) {
            const path = GLib.build_filenamev([dir, GTK_ACCENT_FILE]);
            try {
                const [, old] = GLib.file_get_contents(path);
                if (new TextDecoder().decode(old) === text)
                    continue;
            } catch (_) {}
            // scrittura atomica: GTK 3 scarta tutto il foglio se l'import fallisce
            GLib.file_set_contents(path, text);
        }
    }

    destroy() {
        if (this._timeout)
            GLib.source_remove(this._timeout);
        this._timeout = 0;
        this._ids.forEach(id => this._settings.disconnect(id));
        if (this._iface)
            this._iface.disconnect(this._ifaceId);
        this._iface = null;
    }
}

// ───────────────────────── colore d'accento del tema della Shell ─────────────────────────
//
// Il CSS della Shell non ha variabili: si lascia gnome-shell.css com'è e si
// carica sopra un foglio generato con le sole dichiarazioni che usano
// l'accento del tema (#83a598, le sue versioni trasparenti e le sfumature
// derivate per hover/pressione), ricolorate col colore dello sfondo del
// monitor principale. Le SVG del tema che contengono l'accento (toggle,
// checkbox) vengono ricolorate in cache. Si aggiorna dal vivo.

const THEME_ACCENT = [131, 165, 152];          // #83a598
// colori con cui il tema mescola l'accento per le sfumature
const ACCENT_MIX = ['#fbf1c7', '#ffffff', '#000000', '#1b1d1c', '#e3e2be', '#272926', '#ebdbb2']
    .map(h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)));

const hexRgb = h => [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
const rgbHex = c => '#' + c.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');

// "#rrggbb" del tema → [mix, t] se è l'accento (t = 0) o una sua sfumatura
function accentShade(hex) {
    const c = hexRgb(hex);
    if (c.every((v, i) => v === THEME_ACCENT[i]))
        return [THEME_ACCENT, 0];
    let best = null;
    for (const x of ACCENT_MIX) {
        const ts = [0, 1, 2].filter(i => x[i] !== THEME_ACCENT[i])
            .map(i => (c[i] - THEME_ACCENT[i]) / (x[i] - THEME_ACCENT[i]));
        const t = ts.reduce((a, b) => a + b, 0) / ts.length;
        if (!(t > 0 && t <= 0.6))
            continue;
        const err = Math.max(...[0, 1, 2].map(i => Math.abs(THEME_ACCENT[i] + (x[i] - THEME_ACCENT[i]) * t - c[i])));
        if (err <= 1.6 && (!best || err < best[2]))
            best = [x, t, err];
    }
    return best;
}

class ShellAccent {
    constructor(settings, cacheDir) {
        this._settings = settings;
        this._dir = mkdirp(GLib.build_filenamev([cacheDir, 'shell-accent']));
        this._loaded = null;      // Gio.File del foglio caricato
        this._text = null;
        this._source = null;      // {path, mtime, rules, urls}
        this._timeout = 0;
        this._colorsId = settings.connect('changed::monitor-colors', () => this._schedule());
        this._ctx = St.ThemeContext.get_for_stage(global.stage);
        this._themeId = this._ctx.connect('changed', () => {
            // altro tema della Shell: ricostruire (caricare il foglio non cambia il percorso)
            if (this._themePath() !== this._source?.path)
                this._schedule();
        });
        this._schedule();
    }

    _themePath() {
        return Main.getThemeStylesheet()?.get_path() ?? null;
    }

    _schedule() {
        if (this._timeout)
            GLib.source_remove(this._timeout);
        this._timeout = GLib.timeout_add(GLib.PRIORITY_LOW, 300, () => {
            this._timeout = 0;
            try {
                this._apply();
            } catch (e) {
                console.warn(`[hypr-paper] tema Shell: ${e.message}`);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _color() {
        let colors = {};
        try {
            colors = JSON.parse(this._settings.get_string('monitor-colors')) || {};
        } catch (_) {}
        const mon = Main.layoutManager.primaryMonitor;
        const rgb = mon ? colors[monKey(mon)] ?? colors[`idx:${sortedMonitors().indexOf(mon)}`] : null;
        return Array.isArray(rgb) && rgb.length >= 3 ? rgb.slice(0, 3) : null;
    }

    // regole del tema che usano l'accento: [{sel, decls: [testo]}], più le url delle SVG da ricolorare
    _readSource(path) {
        const file = Gio.File.new_for_path(path);
        const mtime = file.query_info('time::modified', 0, null).get_attribute_uint64('time::modified');
        if (this._source?.path === path && this._source.mtime === mtime)
            return this._source;
        const dir = file.get_parent();
        const css = new TextDecoder().decode(file.load_contents(null)[1]).replace(/\/\*[\s\S]*?\*\//g, '');
        const urls = new Map();   // url nel CSS → percorso della SVG che contiene l'accento
        const svgHasAccent = url => {
            if (!urls.has(url)) {
                let hit = null;
                try {
                    const f = dir.resolve_relative_path(url);
                    const text = new TextDecoder().decode(f.load_contents(null)[1]);
                    if (/#[0-9a-f]{6}/i.test(text) && [...text.matchAll(/#([0-9a-f]{6})\b/gi)].some(m => accentShade(m[1].toLowerCase())))
                        hit = f.get_path();
                } catch (_) {}
                urls.set(url, hit);
            }
            return urls.get(url);
        };
        const rules = [];
        for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
            const sel = m[1].trim();
            if (!sel || sel.startsWith('@'))
                continue;
            const decls = m[2].split(';').map(d => d.trim()).filter(d => {
                if (!d)
                    return false;
                if (/rgba\(\s*131\s*,\s*165\s*,\s*152\s*,/.test(d))
                    return true;
                if ([...d.matchAll(/#([0-9a-f]{6})\b/gi)].some(h => accentShade(h[1].toLowerCase())))
                    return true;
                const u = d.match(/url\(\s*["']?([^"')]+\.svg)["']?\s*\)/i);
                return !!(u && !u[1].includes('://') && svgHasAccent(u[1]));
            });
            if (decls.length)
                rules.push({sel, decls});
        }
        this._source = {path, mtime, rules, urls};
        return this._source;
    }

    _recolor(text, rgb) {
        return text
            .replace(/#([0-9a-f]{6})\b/gi, (all, h) => {
                const s = accentShade(h.toLowerCase());
                if (!s)
                    return all;
                const [x, t] = s;
                return rgbHex(rgb.map((v, i) => v + (x[i] - v) * t));
            })
            .replace(/rgba\(\s*131\s*,\s*165\s*,\s*152\s*,/g, `rgba(${rgb.join(', ')},`);
    }

    _apply() {
        const path = this._themePath();
        const rgb = this._color();
        if (!path || !rgb) {
            this._unload();
            return;
        }
        const src = this._readSource(path);
        const tag = rgbHex(rgb).slice(1);
        // SVG ricolorate, con il colore nel nome (St tiene in cache le immagini per percorso)
        const svgs = new Map();
        for (const [url, svgPath] of src.urls) {
            if (!svgPath)
                continue;
            const name = GLib.path_get_basename(svgPath).replace(/\.svg$/i, '');
            const out = GLib.build_filenamev([this._dir, `${name}-${tag}.svg`]);
            if (!exists(out)) {
                const [, bytes] = GLib.file_get_contents(svgPath);
                GLib.file_set_contents(out, this._recolor(new TextDecoder().decode(bytes), rgb));
            }
            svgs.set(url, Gio.File.new_for_path(out).get_uri());
        }
        let text = `/* Generato da Hypr Paper dalle regole di ${path} */\n`;
        for (const {sel, decls} of src.rules) {
            const body = decls.map(d => this._recolor(d, rgb).replace(/url\(\s*["']?([^"')]+)["']?\s*\)/gi,
                (all, u) => svgs.has(u) ? `url("${svgs.get(u)}")` : all));
            text += `${sel} {\n  ${body.join(';\n  ')};\n}\n`;
        }
        if (this._loaded && text === this._text)
            return;
        // nome sempre nuovo: St tiene i fogli già letti in base al file
        const out = Gio.File.new_for_path(GLib.build_filenamev([this._dir,
            `shell-accent-${tag}-${Date.now()}.css`]));
        GLib.file_set_contents(out.get_path(), text);
        // prima via il vecchio, poi il nuovo (come Open Bar e Isle)
        this._unload();
        this._ctx.get_theme().load_stylesheet(out);
        this._loaded = out;
        this._text = text;
        this._cleanup(tag, out);
    }

    _unload() {
        if (this._loaded) {
            try {
                this._ctx.get_theme()?.unload_stylesheet(this._loaded);
            } catch (_) {}
        }
        this._loaded = null;
        this._text = null;
    }

    // via i fogli e le SVG vecchi
    _cleanup(tag, keep) {
        try {
            const dir = Gio.File.new_for_path(this._dir);
            const en = dir.enumerate_children('standard::name', 0, null);
            let info;
            while ((info = en.next_file(null))) {
                const name = info.get_name();
                const file = dir.get_child(name);
                if (name.endsWith('.css') ? !file.equal(keep) : !name.includes(`-${tag}.`))
                    file.delete(null);
            }
        } catch (_) {}
    }

    destroy() {
        if (this._timeout)
            GLib.source_remove(this._timeout);
        this._timeout = 0;
        this._settings.disconnect(this._colorsId);
        this._ctx.disconnect(this._themeId);
        this._unload();
    }
}

// ───────────────────────────── estensione ─────────────────────────────

export default class HyprPaperExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._backend = new WallpaperBackend(this);
        this._fx = new WallpaperFx(this._backend, this._settings);
        this._focusColor = new FocusColor(this._settings);
        this._gtkAccent = new GtkAccent(this._settings);
        this._shellAccent = new ShellAccent(this._settings, this._backend.cacheDir);

        Main.wm.addKeybinding('toggle-picker', this._settings,
            Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            () => this.toggle());

        this._syncIndicator();
        // colori dei monitor per RWC, anche senza cambiare sfondo
        this._colorsTimeout = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 3, () => {
            this._colorsTimeout = 0;
            this._backend?.updateColors().catch(e => console.warn(`[hypr-paper] colori: ${e.message}`));
            return GLib.SOURCE_REMOVE;
        });
        this._settingsIds = [
            this._settings.connect('changed::show-indicator', () => this._syncIndicator()),
        ];

        // nuovo layout monitor → ricomponi lo sfondo
        this._monitorsId = Main.layoutManager.connect('monitors-changed', () => {
            if (this._monTimeout)
                GLib.source_remove(this._monTimeout);
            this._monTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
                this._monTimeout = 0;
                this._backend.apply().catch(e => console.warn(`[hypr-paper] ${e.message}`));
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    disable() {
        Main.wm.removeKeybinding('toggle-picker');
        this._picker?.destroyNow();
        releaseMotion();
        this._picker = null;
        this._fx?.destroy();
        this._fx = null;
        this._focusColor?.destroy();
        this._focusColor = null;
        this._gtkAccent?.destroy();
        this._gtkAccent = null;
        this._shellAccent?.destroy();
        this._shellAccent = null;
        this._indicator?.destroy();
        this._indicator = null;
        this._settingsIds?.forEach(id => this._settings.disconnect(id));
        if (this._monitorsId)
            Main.layoutManager.disconnect(this._monitorsId);
        if (this._monTimeout)
            GLib.source_remove(this._monTimeout);
        if (this._colorsTimeout)
            GLib.source_remove(this._colorsTimeout);
        this._monitorsId = this._monTimeout = this._colorsTimeout = 0;
        this._backend = null;
        this._settings = null;
    }

    toggle() {
        if (this._picker) {
            this._picker.close();
            return;
        }
        if (Main.overview.visible)
            Main.overview.hide();
        this._picker = new Picker(this._backend, this._settings,
            () => (this._picker = null),
            (path, target) => this._fx.apply(path, target));
    }

    _syncIndicator() {
        const want = this._settings.get_boolean('show-indicator');
        if (want && !this._indicator) {
            this._indicator = new PanelMenu.Button(0.0, 'Hypr Paper', true);
            this._indicator.add_child(new St.Icon({
                icon_name: 'preferences-desktop-wallpaper-symbolic',
                style_class: 'system-status-icon',
            }));
            this._indicator.connect('button-press-event', (_a, ev) => {
                if (ev.get_button() === Clutter.BUTTON_SECONDARY)
                    this.openPreferences();
                else
                    this.toggle();
                return Clutter.EVENT_STOP;
            });
            Main.panel.addToStatusArea(this.uuid, this._indicator);
        } else if (!want && this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }
    }
}
