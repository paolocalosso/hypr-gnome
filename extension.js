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

const IMAGE_EXT = /\.(jpe?g|png|webp|bmp|gif|tiff?|avif|jxl|heic)$/i;
const THUMB_W = 480;            // risoluzione reale delle miniature (HiDPI)
const THUMB_H = 270;
const GAP = 22;
const ANIM_MS = 260;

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
                out.push({name, path, thumb: GLib.build_filenamev([this.thumbDir, `${hash}.jpg`])});
            }
            en.close(null);
        } catch (e) {
            console.warn(`[hypr-paper] impossibile leggere ${this.dir}: ${e.message}`);
        }
        return out.sort((a, b) => a.name.localeCompare(b.name, undefined, {numeric: true}));
    }

    async makeThumbs(images) {
        const items = images.filter(i => !exists(i.thumb)).map(i => ({src: i.path, dest: i.thumb}));
        if (items.length)
            await this._run({mode: 'thumbs', width: THUMB_W, height: THUMB_H, items});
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
    constructor(backend, settings, onClosed) {
        this._backend = backend;
        this._settings = settings;
        this._onClosed = onClosed;
        this._radius = settings.get_int('corner-radius');
        this._tw = settings.get_int('thumb-width');
        this._th = Math.round(this._tw * 9 / 16);
        this._images = backend.listImages();
        this._mons = sortedMonitors();
        const cur = global.display.get_current_monitor();
        const ti = this._mons.findIndex(m => m.index === cur);
        this._target = this._mons.length > 1 ? Math.max(0, ti) : -1;
        this._sel = 0;
        this._closing = false;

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
            if (ev.get_source() === this._root || ev.get_source() === this._bin)
                this.close();
            return Clutter.EVENT_PROPAGATE;
        });

        const area = Main.layoutManager.monitors[global.display.get_current_monitor()] ?? Main.layoutManager.primaryMonitor;
        this._bin = new St.Bin({
            x: area.x, y: area.y, width: area.width, height: area.height,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            reactive: true,
        });
        this._root.add_child(this._bin);

        const vpWidth = Math.min(Math.round(area.width * 0.86), (this._tw + GAP) * 7);

        this._panel = new St.BoxLayout({
            style_class: 'hp-panel',
            orientation: Clutter.Orientation.VERTICAL,
            style: `border-radius: ${this._radius + 10}px;`,
            reactive: true,
        });
        this._bin.set_child(this._panel);

        // intestazione
        const header = new St.BoxLayout({style_class: 'hp-header'});
        header.add_child(new St.Label({text: 'Sfondi', style_class: 'hp-title', y_align: Clutter.ActorAlign.CENTER}));
        header.add_child(new St.Widget({x_expand: true}));
        this._dirLabel = new St.Label({text: this._backend.dir.replace(GLib.get_home_dir(), '~'), style_class: 'hp-dim', y_align: Clutter.ActorAlign.CENTER});
        header.add_child(this._dirLabel);
        this._panel.add_child(header);

        // mappa monitor
        this._panel.add_child(this._buildMonitorMap());

        // carosello
        this._viewport = new St.Widget({
            style_class: 'hp-viewport',
            width: vpWidth,
            height: Math.round(this._th * 1.3),
            clip_to_allocation: true,
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._strip = new St.Widget({y: Math.round(this._th * 0.15)});
        this._viewport.add_child(this._strip);
        this._panel.add_child(this._viewport);

        this._thumbs = this._images.map((img, i) => {
            const b = new St.Button({
                style_class: 'hp-thumb hp-thumb-loading',
                width: this._tw,
                height: this._th,
                x: i * (this._tw + GAP),
                pivot_point: new Graphene.Point({x: 0.5, y: 0.5}),
                style: `border-radius: ${this._radius}px;`,
            });
            b.connect('clicked', () => {
                this._select(i);
                this._applySelected();
            });
            b.connect('notify::hover', () => {
                if (b.hover && i !== this._sel)
                    b.ease({opacity: 230, duration: 120});
                else if (i !== this._sel)
                    b.ease({opacity: 150, duration: 120});
            });
            this._strip.add_child(b);
            return b;
        });

        if (!this._images.length) {
            this._viewport.add_child(new St.Label({
                text: `Nessuna immagine in ${this._backend.dir}`,
                style_class: 'hp-empty',
                x: 20, y: Math.round(this._th * 0.55),
            }));
        }

        // nome file + suggerimenti
        this._nameLabel = new St.Label({style_class: 'hp-name', x_align: Clutter.ActorAlign.CENTER});
        this._panel.add_child(this._nameLabel);
        this._panel.add_child(new St.Label({
            style_class: 'hp-hint',
            x_align: Clutter.ActorAlign.CENTER,
            text: '←/→ scegli   Invio applica   Tab / 1-9 monitor   0 tutti   R casuale   Esc chiudi',
        }));

        this._select(this._sel, false);
        this._refreshMonitors();
    }

    _buildMonitorMap() {
        const box = new St.BoxLayout({style_class: 'hp-monbar', x_align: Clutter.ActorAlign.CENTER});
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
            b.connect('clicked', () => this._setTarget(i));
            map.add_child(b);
            return b;
        });
        box.add_child(map);

        this._allButton = new St.Button({
            style_class: 'hp-all',
            label: 'Tutti',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._allButton.connect('clicked', () => this._setTarget(-1));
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
            if (path) {
                const img = this._images.find(x => x.path === path);
                const src = img && exists(img.thumb) ? img.thumb : path;
                style = `background-image: url("${uriOf(src)}"); ${style}`;
            }
            b.style = style;
            active ? b.add_style_pseudo_class('checked') : b.remove_style_pseudo_class('checked');
        });
        this._target === -1
            ? this._allButton.add_style_pseudo_class('checked')
            : this._allButton.remove_style_pseudo_class('checked');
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
        const vw = this._viewport.width;
        const tx = Math.round(vw / 2 - (this._sel * (this._tw + GAP) + this._tw / 2));
        const dur = animate ? ANIM_MS : 0;
        this._strip.ease({translation_x: tx, duration: dur, mode: Clutter.AnimationMode.EASE_OUT_QUINT});
        this._thumbs.forEach((b, j) => {
            const on = j === this._sel;
            on ? b.add_style_pseudo_class('checked') : b.remove_style_pseudo_class('checked');
            b.ease({
                scale_x: on ? 1.12 : 0.9,
                scale_y: on ? 1.12 : 0.9,
                opacity: on ? 255 : 150,
                duration: dur,
                mode: Clutter.AnimationMode.EASE_OUT_QUINT,
            });
            if (on)
                this._strip.set_child_above_sibling(b, null);
        });
        this._nameLabel.text = this._images[this._sel].name;
        this._refreshMonitors();
    }

    async _loadThumbs() {
        const paint = () => {
            this._images.forEach((img, i) => {
                if (!exists(img.thumb))
                    return;
                const b = this._thumbs[i];
                b.remove_style_class_name('hp-thumb-loading');
                b.style = `background-image: url("${uriOf(img.thumb)}"); border-radius: ${this._radius}px;`;
            });
            this._refreshMonitors();
        };
        paint();
        try {
            await this._backend.makeThumbs(this._images);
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
            await this._backend.assign(img.path, target);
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
            this._select(this._sel - 1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Right: case Clutter.KEY_l: case Clutter.KEY_d:
            this._select(this._sel + 1);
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
        case Clutter.KEY_Tab: case Clutter.KEY_ISO_Left_Tab: {
            // cicla: monitor 1 → 2 → 3 → tutti → 1 …
            const n = this._mons.length;
            const seq = [...Array(n).keys(), -1];
            const pos = seq.indexOf(this._target);
            const dir = shift || s === Clutter.KEY_ISO_Left_Tab ? -1 : 1;
            this._setTarget(seq[(pos + dir + seq.length) % seq.length]);
            return Clutter.EVENT_STOP;
        }
        case Clutter.KEY_0: case Clutter.KEY_KP_0:
            this._setTarget(-1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_r: case Clutter.KEY_R:
            if (this._images.length > 1)
                this._select(Math.floor(Math.random() * this._images.length));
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
        this._panel.set_pivot_point(0.5, 0.5);
        this._panel.scale_x = this._panel.scale_y = 0.94;
        this._root.ease({opacity: 255, duration: 180, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        this._panel.ease({scale_x: 1, scale_y: 1, duration: 260, mode: Clutter.AnimationMode.EASE_OUT_BACK});
    }

    close() {
        if (this._closing)
            return;
        this._closing = true;
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
        this._panel.ease({scale_x: 0.96, scale_y: 0.96, duration: 160, mode: Clutter.AnimationMode.EASE_IN_QUAD});
        this._root.ease({
            opacity: 0,
            duration: 160,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onStopped: () => {
                this._root.destroy();
                this._onClosed?.();
            },
        });
    }

    destroyNow() {
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
        this._closing = true;
        this._root?.destroy();
    }
}

// ───────────────────────────── estensione ─────────────────────────────

export default class HyprPaperExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._backend = new WallpaperBackend(this);

        Main.wm.addKeybinding('toggle-picker', this._settings,
            Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
            () => this.toggle());

        this._syncIndicator();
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
        this._picker = null;
        this._indicator?.destroy();
        this._indicator = null;
        this._settingsIds?.forEach(id => this._settings.disconnect(id));
        if (this._monitorsId)
            Main.layoutManager.disconnect(this._monitorsId);
        if (this._monTimeout)
            GLib.source_remove(this._monTimeout);
        this._monitorsId = this._monTimeout = 0;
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
        this._picker = new Picker(this._backend, this._settings, () => (this._picker = null));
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
