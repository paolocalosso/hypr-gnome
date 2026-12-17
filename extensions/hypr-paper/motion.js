// Hypr Paper — apertura e chiusura del pannello con le animazioni di Hypr Motion
// OPR Torino — Paolo Calosso
//
// Hypr Motion (hypr-motion@paolo.local) anima l'apertura delle finestre con uno
// stile (popin, slide, slidefade, fade), una durata e una curva di Bézier che
// può andare oltre 1 (rimbalzo). Qui si leggono le stesse impostazioni, dalla
// cartella dell'estensione, e si anima allo stesso modo il pannello del
// picker, all'apertura e alla chiusura. Senza Hypr Motion attiva, o con stile
// "default", il picker tiene le sue animazioni.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';
import Clutter from 'gi://Clutter';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

const UUID = 'hypr-motion@paolo.local';
const SCHEMA = 'org.gnome.shell.extensions.hypr-motion';
// Le curve predefinite di Hypr Motion.
const FALLBACK_BEZIER = {open: [0.05, 0.9, 0.1, 1.05], close: [0.4, 0, 0.2, 1]};

const clamp01 = v => Math.min(1, Math.max(0, v));

// Stessa semantica di bezier.js di Hypr Motion (CSS cubic-bezier).
function parseBezier(str) {
    const p = String(str).split(/[\s,]+/).filter(s => s.length > 0).map(Number);
    if (p.length !== 4 || p.some(n => !Number.isFinite(n)) || p[0] < 0 || p[0] > 1 || p[2] < 0 || p[2] > 1)
        return null;
    return p;
}

function makeBezier([x1, y1, x2, y2]) {
    const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
    const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    const sampleX = t => ((ax * t + bx) * t + cx) * t;
    const sampleY = t => ((ay * t + by) * t + cy) * t;
    const slopeX = t => (3 * ax * t + 2 * bx) * t + cx;
    const solveT = x => {
        let t = x;
        for (let i = 0; i < 8; i++) {
            const err = sampleX(t) - x;
            if (Math.abs(err) < 1e-6)
                return t;
            const d = slopeX(t);
            if (Math.abs(d) < 1e-6)
                break;
            t -= err / d;
        }
        let lo = 0, hi = 1;
        t = x;
        for (let i = 0; i < 60; i++) {
            const v = sampleX(t);
            if (Math.abs(v - x) < 1e-6)
                break;
            if (v < x)
                lo = t;
            else
                hi = t;
            t = (lo + hi) / 2;
        }
        return t;
    };
    return x => (x <= 0 ? 0 : x >= 1 ? 1 : sampleY(solveT(x)));
}

let _settings = null;

// Le impostazioni di Hypr Motion, dallo schema nella sua cartella; null se non c'è.
function motionSettings() {
    if (_settings)
        return _settings;
    const dirs = [];
    const ext = Main.extensionManager.lookup(UUID);
    if (ext?.path)
        dirs.push(GLib.build_filenamev([ext.path, 'schemas']));
    dirs.push(GLib.build_filenamev([GLib.get_user_data_dir(), 'gnome-shell', 'extensions', UUID, 'schemas']));
    for (const d of GLib.get_system_data_dirs())
        dirs.push(GLib.build_filenamev([d, 'gnome-shell', 'extensions', UUID, 'schemas']));
    for (const dir of dirs) {
        if (!GLib.file_test(GLib.build_filenamev([dir, 'gschemas.compiled']), GLib.FileTest.EXISTS))
            continue;
        try {
            const source = Gio.SettingsSchemaSource.new_from_directory(dir, Gio.SettingsSchemaSource.get_default(), false);
            const schema = source.lookup(SCHEMA, false);
            if (schema?.has_key('open-style')) {
                _settings = new Gio.Settings({settings_schema: schema});
                return _settings;
            }
        } catch (_) {}
    }
    return null;
}

/** Da chiamare al disable: lascia le impostazioni di Hypr Motion. */
export function releaseMotion() {
    _settings = null;
}

function motionActive() {
    const ext = Main.extensionManager.lookup(UUID);
    return ext?.state === (ExtensionState.ACTIVE ?? ExtensionState.ENABLED);
}

/**
 * Anima `actor` (il pannello, centrato su `monitor`) come Hypr Motion apre
 * (`kind` 'open') o chiude ('close') le finestre: stile, durata e curva di
 * quel verso. Ritorna una funzione che la ferma subito (aperta: pannello a
 * posto; chiusa: `onDone`), oppure null se non c'è nulla da fare: allora resta
 * l'animazione del picker. Chiudendo, `onDone` arriva a fine animazione.
 */
export function animate(actor, monitor, kind = 'open', onDone = null) {
    if (!motionActive() || St.Settings.get().reducedMotion === St.ReducedMotion.REDUCE ||
        !St.Settings.get().enable_animations)
        return null;
    const s = motionSettings();
    if (!s)
        return null;
    const style = s.get_string(`${kind}-style`);
    if (!['popin', 'slide', 'slidefade', 'fade'].includes(style))
        return null;
    const duration = Math.max(50, s.get_int(`${kind}-duration`));
    const curve = makeBezier(parseBezier(s.get_string(`${kind}-bezier`)) ?? FALLBACK_BEZIER[kind]);

    actor.set_pivot_point(0.5, 0.5);
    let apply;
    if (style === 'fade') {
        apply = v => {
            actor.opacity = Math.round(clamp01(v) * 255);
        };
    } else if (style === 'popin') {
        const s0 = s.get_int('popin-percent') / 100;
        apply = v => {
            const k = s0 + (1 - s0) * v;
            actor.scale_x = actor.scale_y = k;
            actor.opacity = Math.round(clamp01(v) * 255);
        };
    } else {
        // Verso il bordo più vicino al centro del pannello, come Hypr Motion
        // fa con le finestre: il pannello è centrato sul monitor.
        const [, w] = actor.get_preferred_width(-1);
        const [, h] = actor.get_preferred_height(w);
        const left = (monitor.width - w) / 2, top = (monitor.height - h) / 2;
        const cx = monitor.width / 2, cy = monitor.height / 2;
        const options = [
            [cx, [-(left + w), 0]],
            [monitor.width - cx, [monitor.width - left, 0]],
            [cy, [0, -(top + h)]],
            [monitor.height - cy, [0, monitor.height - top]],
        ].sort((a, b) => a[0] - b[0]);
        const [dx, dy] = options[0][1];
        const fade = style === 'slidefade';
        const k = fade ? s.get_int('slidefade-percent') / 100 : 1;
        apply = v => {
            actor.translation_x = dx * k * (1 - v);
            actor.translation_y = dy * k * (1 - v);
            actor.opacity = fade ? Math.round(clamp01(v) * 255) : 255;
        };
    }
    // v = quanto il pannello è "presente": aprendo da 0 a 1, chiudendo da 1 a 0.
    const at = kind === 'close' ? p => apply(1 - curve(p)) : p => apply(curve(p));

    const end = () => {
        if (kind === 'close') {
            onDone?.();
            return;
        }
        actor.opacity = 255;
        actor.scale_x = actor.scale_y = 1;
        actor.translation_x = actor.translation_y = 0;
        onDone?.();
    };
    let done = false;
    let safetyId = 0;
    const timeline = new Clutter.Timeline({actor, duration});
    const stop = () => {
        if (done)
            return;
        done = true;
        if (safetyId)
            GLib.source_remove(safetyId);
        safetyId = 0;
        timeline.stop();
        end();
    };
    timeline.connect('new-frame', () => {
        if (!done)
            at(timeline.get_progress());
    });
    timeline.connect('completed', stop);
    // Se non arrivano fotogrammi, il pannello non resta a metà.
    safetyId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, duration + 1000, () => {
        safetyId = 0;
        stop();
        return GLib.SOURCE_REMOVE;
    });
    at(0);
    timeline.start();
    return {stop, duration};
}
