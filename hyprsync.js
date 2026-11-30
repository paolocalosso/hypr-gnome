// Lettura delle impostazioni di Hypr Motion, condivisa da extension.js e
// prefs.js. Hypr Motion ha il suo schema nella propria cartella, quindi lo si
// carica da lì: se l'estensione non c'è, si ottiene null e si usano le
// impostazioni di questa estensione.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const HYPR_UUID = 'hypr-motion@paolo.local';
const HYPR_SCHEMA = 'org.gnome.shell.extensions.hypr-motion';

// Gli effetti di apertura di Hypr Motion che hanno un equivalente per i menù.
// 'default' (l'animazione di GNOME) diventa 'classic', l'animazione di
// questa estensione più vicina a quella di GNOME.
const STYLE_MAP = {
    popin: 'popin',
    slide: 'slide',
    slidefade: 'slidefade',
    fade: 'fade',
    default: 'classic',
};

/** Cartelle dove può essere installata Hypr Motion. */
function candidateDirs(extensionPath) {
    const dirs = [];
    if (extensionPath)
        dirs.push(extensionPath);
    dirs.push(GLib.build_filenamev([GLib.get_user_data_dir(), 'gnome-shell', 'extensions', HYPR_UUID]));
    for (const d of GLib.get_system_data_dirs())
        dirs.push(GLib.build_filenamev([d, 'gnome-shell', 'extensions', HYPR_UUID]));
    return dirs;
}

/**
 * @param {string|null} extensionPath cartella di Hypr Motion, se nota
 * @returns {Gio.Settings|null}
 */
export function openHyprSettings(extensionPath = null) {
    for (const dir of candidateDirs(extensionPath)) {
        const schemaDir = GLib.build_filenamev([dir, 'schemas']);
        if (!GLib.file_test(GLib.build_filenamev([schemaDir, 'gschemas.compiled']), GLib.FileTest.EXISTS))
            continue;
        try {
            const source = Gio.SettingsSchemaSource.new_from_directory(
                schemaDir, Gio.SettingsSchemaSource.get_default(), false);
            const schema = source.lookup(HYPR_SCHEMA, false);
            if (schema)
                return new Gio.Settings({settings_schema: schema});
        } catch (e) {
            console.warn(`menu-switch-animation: Hypr Motion schema in ${schemaDir}: ${e}`);
        }
    }
    return null;
}

/**
 * Effetto, curva, scala (e durata) dell'apertura finestre di Hypr Motion,
 * già tradotti per i menù.
 * @param {Gio.Settings} hypr
 */
export function readHyprOpen(hypr) {
    return {
        style: STYLE_MAP[hypr.get_string('open-style')] ?? 'classic',
        bezier: hypr.get_string('open-bezier'),
        scale: hypr.get_int('popin-percent'),
        duration: hypr.get_int('open-duration'),
    };
}

export const HYPR_KEYS = ['open-style', 'open-bezier', 'popin-percent', 'open-duration'];
