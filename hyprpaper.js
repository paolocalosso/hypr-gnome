/* Local patch (OPR): menu border color from the wallpaper, through Hypr Paper.
 *
 * Hypr Paper (hypr-paper@oprtorino.net) stores the accent color of each
 * monitor's wallpaper in its "monitor-colors" key, as
 * {"<width>x<height>@<x>,<y>": [r, g, b], "idx:<i>": [r, g, b]} (0-255), with
 * monitors numbered from left to right. Its schema lives in its own folder, so
 * it is loaded from there.
 *
 * Open Bar writes one stylesheet for every menu, so the per-monitor color is
 * done with a style class: each popup menu gets "obar-mon-<index>" (index in
 * Main.layoutManager.monitors) when it opens, and the stylesheet carries one
 * border-color rule per monitor (see menuBorderCss below).
 */

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const UUID = 'hypr-paper@oprtorino.net';
const SCHEMA = 'org.gnome.shell.extensions.hypr-paper';
const KEY = 'mb-wallpaper';
const CLASS_PREFIX = 'obar-mon-';

let obar = null;
let hpSettings = null;
let hpChangedId = 0;
let keyChangedId = 0;
let monitorsChangedId = 0;
let reloadId = 0;
let origOpen = null;
let colors = {};

function schemaDirs() {
    const dirs = [];
    const ext = Main.extensionManager.lookup(UUID);
    if (ext?.path)
        dirs.push(GLib.build_filenamev([ext.path, 'schemas']));
    dirs.push(GLib.build_filenamev([GLib.get_user_data_dir(), 'gnome-shell', 'extensions', UUID, 'schemas']));
    for (const d of GLib.get_system_data_dirs())
        dirs.push(GLib.build_filenamev([d, 'gnome-shell', 'extensions', UUID, 'schemas']));
    return dirs;
}

function readColors() {
    try {
        colors = JSON.parse(hpSettings.get_string('monitor-colors')) ?? {};
    } catch (_) {
        colors = {};
    }
}

function openHyprPaper() {
    if (hpSettings)
        return true;
    for (const dir of schemaDirs()) {
        if (!GLib.file_test(GLib.build_filenamev([dir, 'gschemas.compiled']), GLib.FileTest.EXISTS))
            continue;
        try {
            const source = Gio.SettingsSchemaSource.new_from_directory(dir, Gio.SettingsSchemaSource.get_default(), false);
            const schema = source.lookup(SCHEMA, false);
            if (!schema?.has_key('monitor-colors'))
                continue;
            hpSettings = new Gio.Settings({ settings_schema: schema });
            hpChangedId = hpSettings.connect('changed::monitor-colors', () => {
                readColors();
                scheduleReload();
            });
            readColors();
            return true;
        } catch (e) {
            console.log(`[openbar] Hypr Paper schema in ${dir}: ${e}`);
        }
    }
    return false;
}

function closeHyprPaper() {
    if (hpSettings && hpChangedId)
        hpSettings.disconnect(hpChangedId);
    hpSettings = null;
    hpChangedId = 0;
    colors = {};
}

function enabled() {
    try {
        return obar?._settings?.get_boolean(KEY) ?? false;
    } catch (_) {
        return false;
    }
}

// Regenerate the stylesheet, once for a burst of changes
function scheduleReload() {
    if (reloadId)
        GLib.source_remove(reloadId);
    reloadId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
        reloadId = 0;
        obar?.reloadWallpaperStyle?.();
        return GLib.SOURCE_REMOVE;
    });
}

function monitorIndexFor(menu) {
    const layout = Main.layoutManager;
    let index = -1;
    for (const actor of [menu.sourceActor, menu.actor]) {
        if (!actor)
            continue;
        try {
            index = layout.findIndexForActor(actor);
        } catch (_) {
            index = -1;
        }
        if (index >= 0)
            break;
    }
    return index >= 0 ? index : layout.primaryIndex;
}

function tagMenu(menu) {
    const box = menu?.box;
    if (!box?.get_style_class_name)
        return;
    const wanted = `${CLASS_PREFIX}${monitorIndexFor(menu)}`;
    const classes = (box.get_style_class_name() ?? '').split(/\s+/);
    for (const c of classes) {
        if (c.startsWith(CLASS_PREFIX) && c !== wanted)
            box.remove_style_class_name(c);
    }
    if (!classes.includes(wanted))
        box.add_style_class_name(wanted);
}

/** Start following Hypr Paper; obar is the Open Bar extension object. */
export function init(ext) {
    obar = ext;
    openHyprPaper();

    keyChangedId = obar._settings.connect(`changed::${KEY}`, () => {
        if (enabled())
            openHyprPaper();
        scheduleReload();
    });
    monitorsChangedId = Main.layoutManager.connect('monitors-changed', () => {
        if (enabled())
            scheduleReload();
    });

    origOpen = PopupMenu.PopupMenu.prototype.open;
    PopupMenu.PopupMenu.prototype.open = function (...args) {
        if (enabled()) {
            try {
                tagMenu(this);
            } catch (e) {
                console.log(`[openbar] menu monitor class: ${e}`);
            }
        }
        return origOpen.apply(this, args);
    };
}

/** Stop following Hypr Paper and undo the injection. */
export function dispose() {
    if (origOpen) {
        PopupMenu.PopupMenu.prototype.open = origOpen;
        origOpen = null;
    }
    if (keyChangedId && obar?._settings)
        obar._settings.disconnect(keyChangedId);
    keyChangedId = 0;
    if (monitorsChangedId)
        Main.layoutManager.disconnect(monitorsChangedId);
    monitorsChangedId = 0;
    if (reloadId)
        GLib.source_remove(reloadId);
    reloadId = 0;
    closeHyprPaper();
    obar = null;
}

/** [r, g, b] (0-255) of the wallpaper on monitor index i, or null. */
function colorForMonitor(i) {
    const monitors = Main.layoutManager.monitors;
    const m = monitors[i];
    if (!m)
        return null;
    let rgb = colors[`${m.width}x${m.height}@${m.x},${m.y}`];
    if (!Array.isArray(rgb)) {
        const sorted = [...monitors].sort((a, b) => a.x - b.x || a.y - b.y);
        rgb = colors[`idx:${sorted.indexOf(m)}`];
    }
    if (!Array.isArray(rgb) || rgb.length < 3)
        return null;
    return rgb.slice(0, 3).map(v => Math.min(255, Math.max(0, Math.round(Number(v) || 0))));
}

/**
 * One border-color rule per monitor for the popup menus, or '' when the
 * option is off or Hypr Paper has no colors.
 *
 * @param {string} openmenuClass - '.openmenu' or '' (menus of the whole shell)
 * @param {number} alpha - border opacity, as for the plain menu border
 */
export function menuBorderCss(openmenuClass, alpha) {
    if (!enabled() || !openHyprPaper())
        return '';
    let css = '';
    Main.layoutManager.monitors.forEach((_m, i) => {
        const rgb = colorForMonitor(i);
        if (!rgb)
            return;
        css += `
            ${openmenuClass}.popup-menu-content.${CLASS_PREFIX}${i} {
                border-color: rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha}) !important; /* menu border from the wallpaper (local patch OPR) */
            }
        `;
    });
    return css;
}
