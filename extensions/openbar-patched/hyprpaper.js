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
 * Main.layoutManager.monitors) when it opens (hooked on BoxPointer.open, since
 * Menu Switch Animation replaces menu.open on each panel menu with a wrapper
 * around the original method, which would skip a hook on PopupMenu.open), and the stylesheet carries one
 * border-color rule per monitor (see menuBorderCss below).
 *
 * The same goes for the border of the Islands / Trilands buttons: the three
 * zone boxes of each panel (the main one and OmniPanel's secondary panels) get
 * "obar-mon-<index>" (see barBorderCss). The class goes on the boxes and not on
 * the panel because OmniPanel copies the main panel's classes onto its own.
 *
 * And for the border of the dash / Dash to Dock (one dock per monitor): the
 * #dash actor of each dock gets "obar-mon-<index>" (see dashBorderCss).
 *
 * The shell's modal dialogs (log out, power off, authentication...) go with the
 * menus, as Open Bar paints them with the menu border: their .modal-dialog box
 * gets "obar-mon-<index>" when the dialog opens (see dialogBorderCss).
 */

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

const UUID = 'hypr-paper@oprtorino.net';
const SCHEMA = 'org.gnome.shell.extensions.hypr-paper';
const KEY = 'mb-wallpaper';
const BAR_KEY = 'bar-border-wallpaper';
const DASH_KEY = 'dash-border-wallpaper';
const DIALOG_BTN_KEY = 'dialog-buttons-wallpaper';
const ACCENT_KEY = 'accent-wallpaper';
const CLASS_PREFIX = 'obar-mon-';

let obar = null;
let hpSettings = null;
let hpChangedId = 0;
let keyChangedId = 0;
let barKeyChangedId = 0;
let dashKeyChangedId = 0;
let dialogBtnKeyChangedId = 0;
let accentKeyChangedId = 0;
let uiAddedId = 0;
let tagId = 0;
let monitorsChangedId = 0;
let reloadId = 0;
let origOpen = null;
let origDialogOpen = null;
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

function enabled(key = KEY) {
    try {
        return obar?._settings?.get_boolean(key) ?? false;
    } catch (_) {
        return false;
    }
}

const anyEnabled = () => enabled(KEY) || enabled(BAR_KEY) || enabled(DASH_KEY) || enabled(DIALOG_BTN_KEY) || enabled(ACCENT_KEY);
const dialogsTagged = () => enabled(KEY) || enabled(DIALOG_BTN_KEY);

function setMonitorClass(actor, index) {
    if (!actor?.get_style_class_name)
        return;
    const wanted = `${CLASS_PREFIX}${index}`;
    const classes = (actor.get_style_class_name() ?? '').split(/\s+/);
    for (const c of classes) {
        if (c.startsWith(CLASS_PREFIX) && c !== wanted)
            actor.remove_style_class_name(c);
    }
    if (!classes.includes(wanted))
        actor.add_style_class_name(wanted);
}

// The main panel plus OmniPanel's secondary panels (each in its own #panelBox)
function allPanels() {
    const layout = Main.layoutManager;
    const panels = [Main.panel];
    for (const child of layout.uiGroup.get_children()) {
        if (child === layout.panelBox || child.name !== 'panelBox')
            continue;
        const panel = child.get_first_child?.();
        if (panel?._leftBox && !panels.includes(panel))
            panels.push(panel);
    }
    return panels;
}

function tagPanels() {
    const layout = Main.layoutManager;
    for (const panel of allPanels()) {
        let index = Number.isInteger(panel._monitorIndex) ? panel._monitorIndex : -1;
        if (index < 0) {
            try {
                index = layout.findIndexForActor(panel);
            } catch (_) {
                index = -1;
            }
        }
        if (index < 0)
            index = layout.primaryIndex;
        for (const box of [panel._leftBox, panel._centerBox, panel._rightBox])
            setMonitorClass(box, index);
    }
}

// The #dash of the overview and of every Dash to Dock dock, with its monitor
function allDashes() {
    const layout = Main.layoutManager;
    const dashes = [];
    if (Main.overview?.dash)
        dashes.push([Main.overview.dash, layout.primaryIndex]);
    for (const child of layout.uiGroup.get_children()) {
        if (child.name !== 'dashtodockContainer' || !child.dash)
            continue;
        let index = child.monitorIndex ?? child._monitorIndex;
        if (!Number.isInteger(index) || index < 0) {
            try {
                index = layout.findIndexForActor(child);
            } catch (_) {
                index = -1;
            }
        }
        dashes.push([child.dash, index >= 0 ? index : layout.primaryIndex]);
    }
    return dashes;
}

function tagDashes() {
    for (const [dash, index] of allDashes())
        setMonitorClass(dash, index);
}

// OmniPanel builds its panels after us and again when the monitors change,
// Dash to Dock rebuilds its docks on its own settings changes too
function scheduleTag(delay = 500) {
    if (tagId)
        GLib.source_remove(tagId);
    tagId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
        tagId = 0;
        if (enabled(BAR_KEY)) {
            try {
                tagPanels();
            } catch (e) {
                console.log(`[openbar] panel monitor class: ${e}`);
            }
        }
        if (enabled(DASH_KEY)) {
            try {
                tagDashes();
            } catch (e) {
                console.log(`[openbar] dash monitor class: ${e}`);
            }
        }
        return GLib.SOURCE_REMOVE;
    });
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

// Monitor under the pointer, when the menu is being opened by a click
function pointerMonitor() {
    let type;
    try {
        type = Clutter.get_current_event()?.type();
    } catch (_) {
        return -1;
    }
    const pointerEvents = [Clutter.EventType.BUTTON_PRESS, Clutter.EventType.BUTTON_RELEASE,
        Clutter.EventType.TOUCH_BEGIN, Clutter.EventType.TOUCH_END];
    if (!pointerEvents.includes(type))
        return -1;
    const [x, y] = global.get_pointer();
    return monitorAt(x, y);
}

function monitorAt(x, y) {
    return Main.layoutManager.monitors.findIndex(m =>
        x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height);
}

// Menus that open where you click (Shell Desktop Icons, the background menu)
// hang on Main.layoutManager.dummyCursor, moved there just before opening.
// Its allocation, which findIndexForActor reads, is still the old place
// until the next layout, so the first menu on another monitor took the
// previous monitor's colour: its requested position (x, y) is already
// right. Otherwise, opened by a click, the menu is on the pointer's monitor;
// from the keyboard, the source actor decides.
function monitorIndexFor(boxPointer) {
    const layout = Main.layoutManager;
    const src = boxPointer._sourceActor;
    let index = -1;
    if (src && src === layout.dummyCursor)
        index = monitorAt(src.x, src.y);
    if (index < 0)
        index = pointerMonitor();
    if (index >= 0)
        return index;
    for (const actor of [boxPointer._sourceActor, boxPointer]) {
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

// A ModalDialog shows its .modal-dialog box (dialogLayout._dialog) on the
// monitor its constraint was set to when it opened
function tagDialog(dialog) {
    const box = dialog?.dialogLayout?._dialog;
    if (!box?.has_style_class_name?.('modal-dialog'))
        return;
    let index = dialog._monitorConstraint?.index;
    if (!Number.isInteger(index) || index < 0)
        index = global.display.get_current_monitor();
    setMonitorClass(box, index);
}

// The BoxPointer of a popup menu holds the menu's .popup-menu-content box
function tagMenu(boxPointer) {
    const content = boxPointer?.bin?.get_child?.();
    if (content?.has_style_class_name?.('popup-menu-content'))
        setMonitorClass(content, monitorIndexFor(boxPointer));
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
    barKeyChangedId = obar._settings.connect(`changed::${BAR_KEY}`, () => {
        if (enabled(BAR_KEY))
            openHyprPaper();
        scheduleTag(0);
        scheduleReload();
    });
    dashKeyChangedId = obar._settings.connect(`changed::${DASH_KEY}`, () => {
        if (enabled(DASH_KEY))
            openHyprPaper();
        scheduleTag(0);
        scheduleReload();
    });
    dialogBtnKeyChangedId = obar._settings.connect(`changed::${DIALOG_BTN_KEY}`, () => {
        if (enabled(DIALOG_BTN_KEY))
            openHyprPaper();
        scheduleReload();
    });
    accentKeyChangedId = obar._settings.connect(`changed::${ACCENT_KEY}`, () => {
        if (enabled(ACCENT_KEY))
            openHyprPaper();
        scheduleReload();
    });
    monitorsChangedId = Main.layoutManager.connect('monitors-changed', () => {
        scheduleTag(1000);
        if (anyEnabled())
            scheduleReload();
    });
    uiAddedId = Main.layoutManager.uiGroup.connect(obar.addedSignal ?? 'child-added', (_group, child) => {
        if (child?.name === 'panelBox' || child?.name === 'dashtodockContainer')
            scheduleTag();
    });
    scheduleTag(0);

    origOpen = BoxPointer.BoxPointer.prototype.open;
    BoxPointer.BoxPointer.prototype.open = function (...args) {
        if (enabled()) {
            try {
                tagMenu(this);
            } catch (e) {
                console.log(`[openbar] menu monitor class: ${e}`);
            }
        }
        return origOpen.apply(this, args);
    };

    origDialogOpen = ModalDialog.ModalDialog.prototype.open;
    ModalDialog.ModalDialog.prototype.open = function (...args) {
        const ret = origDialogOpen.apply(this, args);
        if (dialogsTagged()) {
            try {
                tagDialog(this);
            } catch (e) {
                console.log(`[openbar] dialog monitor class: ${e}`);
            }
        }
        return ret;
    };
}

/** Stop following Hypr Paper and undo the injection. */
export function dispose() {
    if (origOpen) {
        BoxPointer.BoxPointer.prototype.open = origOpen;
        origOpen = null;
    }
    if (origDialogOpen) {
        ModalDialog.ModalDialog.prototype.open = origDialogOpen;
        origDialogOpen = null;
    }
    if (keyChangedId && obar?._settings)
        obar._settings.disconnect(keyChangedId);
    keyChangedId = 0;
    if (barKeyChangedId && obar?._settings)
        obar._settings.disconnect(barKeyChangedId);
    barKeyChangedId = 0;
    if (dashKeyChangedId && obar?._settings)
        obar._settings.disconnect(dashKeyChangedId);
    dashKeyChangedId = 0;
    if (dialogBtnKeyChangedId && obar?._settings)
        obar._settings.disconnect(dialogBtnKeyChangedId);
    dialogBtnKeyChangedId = 0;
    if (accentKeyChangedId && obar?._settings)
        obar._settings.disconnect(accentKeyChangedId);
    accentKeyChangedId = 0;
    if (uiAddedId)
        Main.layoutManager.uiGroup.disconnect(uiAddedId);
    uiAddedId = 0;
    if (tagId)
        GLib.source_remove(tagId);
    tagId = 0;
    if (monitorsChangedId)
        Main.layoutManager.disconnect(monitorsChangedId);
    monitorsChangedId = 0;
    if (reloadId)
        GLib.source_remove(reloadId);
    reloadId = 0;
    closeHyprPaper();
    obar = null;
}

/**
 * Menu selection/accent color (quick toggles, sliders, calendar...) from the
 * wallpaper of the primary monitor, as Open Bar's "mscolor" strings (0-1), or
 * null when the option is off or Hypr Paper has no colors. Read from Hypr
 * Paper's "monitor-colors" when the stylesheet is built, so it changes together
 * with the borders instead of waiting for the auto-theme palette.
 */
export function accentColor() {
    if (!enabled(ACCENT_KEY) || !openHyprPaper())
        return null;
    const rgb = colorForMonitor(Main.layoutManager.primaryIndex);
    return rgb ? rgb.map(v => String(v / 255)) : null;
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

/**
 * One border-color rule per monitor for the Islands / Trilands buttons, or ''
 * when the option is off or Hypr Paper has no colors. Placed before the hover
 * rules, which keep their own border color; with Window-Max Bar the border
 * keeps its own color too.
 *
 * @param {string} openbarClass - '.openbar'
 * @param {number} alpha - border opacity (Bar Border alpha)
 * @param {string|null} wmaxBorder - border color with a maximized window, or
 *     null when Window-Max Bar keeps the normal border
 */
export function barBorderCss(openbarClass, alpha, wmaxBorder) {
    if (!enabled(BAR_KEY) || !openHyprPaper())
        return '';
    let css = '';
    Main.layoutManager.monitors.forEach((_m, i) => {
        const rgb = colorForMonitor(i);
        if (!rgb)
            return;
        css += `
        #panel${openbarClass} .${CLASS_PREFIX}${i} .panel-button {
            border-color: rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha}) !important; /* bar border from the wallpaper (local patch OPR) */
        }`;
        if (wmaxBorder)
            css += `
        #panel${openbarClass}:windowmax .${CLASS_PREFIX}${i} .panel-button {
            border-color: ${wmaxBorder} !important;
        }`;
    });
    return css;
}

/**
 * One border-color rule per monitor for the dash / Dash to Dock (background
 * border and separator), or '' when the option is off or Hypr Paper has no
 * colors.
 *
 * @param {number} alpha - border opacity of the chosen Dash / Dock style
 */
export function dashBorderCss(alpha) {
    if (!enabled(DASH_KEY) || !openHyprPaper())
        return '';
    let css = '';
    Main.layoutManager.monitors.forEach((_m, i) => {
        const rgb = colorForMonitor(i);
        if (!rgb)
            return;
        const color = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`;
        css += `
        #dash.${CLASS_PREFIX}${i} .dash-background {
            border-color: ${color} !important; /* dash border from the wallpaper (local patch OPR) */
        }
        #dash.${CLASS_PREFIX}${i} .dash-separator {
            background-color: ${color} !important;
        }`;
    });
    return css;
}

/**
 * One border-color rule per monitor for the shell's modal dialogs, or '' when
 * the menu option is off or Hypr Paper has no colors. Only the colour: the
 * width stays whatever Open Bar (Gnome Shell styles) or the theme gives them.
 *
 * @param {number} alpha - border opacity, as for the menu border
 */
export function dialogBorderCss(alpha) {
    if (!enabled() || !openHyprPaper())
        return '';
    let css = '';
    Main.layoutManager.monitors.forEach((_m, i) => {
        const rgb = colorForMonitor(i);
        if (!rgb)
            return;
        css += `
        .modal-dialog.${CLASS_PREFIX}${i} {
            border-color: rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha}) !important; /* dialog border from the wallpaper (local patch OPR) */
        }`;
    });
    return css;
}

/**
 * Dialog buttons tinted with the wallpaper accent of the dialog's monitor: a
 * thin accent border, the default button slightly filled, hover and focus
 * filled more. The text colour stays Open Bar's / the theme's. '' when the
 * option is off or Hypr Paper has no colors.
 */
export function dialogButtonsCss() {
    if (!enabled(DIALOG_BTN_KEY) || !openHyprPaper())
        return '';
    let css = '';
    Main.layoutManager.monitors.forEach((_m, i) => {
        const rgb = colorForMonitor(i);
        if (!rgb)
            return;
        const c = a => `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
        const sel = state => [
            `.modal-dialog.${CLASS_PREFIX}${i} .modal-dialog-linked-button${state}`,
            `.modal-dialog.${CLASS_PREFIX}${i} .modal-dialog-button${state}`,
        ].join(', ');
        css += `
        /* dialog buttons from the wallpaper (local patch OPR) */
        ${sel('')} {
            border-color: ${c(0.35)} !important;
        }
        ${sel(':default')} {
            background-color: ${c(0.25)} !important;
            border-color: ${c(0.6)} !important;
        }
        ${sel(':hover')} {
            background-color: ${c(0.35)} !important;
            border-color: ${c(0.75)} !important;
        }
        ${sel(':focus')}, ${sel(':selected')} {
            background-color: ${c(0.45)} !important;
            border-color: ${c(0.95)} !important;
        }
        ${sel(':active')} {
            background-color: ${c(0.6)} !important;
        }`;
    });
    return css;
}
