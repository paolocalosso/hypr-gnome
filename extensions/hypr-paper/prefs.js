import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import Gdk from 'gi://Gdk';
import Adw from 'gi://Adw';
import GLib from 'gi://GLib';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {
    ANGLE_EFFECTS, EFFECTS, LAYOUTS, MODES, ORIGIN_EFFECTS, ORIGINS, PANEL_ANIMATIONS, THUMB_ANIMATIONS,
} from './catalog.js';

export default class HyprPaperPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const s = this.getSettings();
        const page = new Adw.PreferencesPage({icon_name: 'preferences-desktop-wallpaper-symbolic'});
        window.add(page);

        // ── sorgente
        const src = new Adw.PreferencesGroup({title: 'Sfondi'});
        page.add(src);

        const dirRow = new Adw.ActionRow({title: 'Cartella', subtitle: s.get_string('wallpaper-dir')});
        const pick = new Gtk.Button({icon_name: 'folder-open-symbolic', valign: Gtk.Align.CENTER});
        pick.connect('clicked', () => {
            const dlg = new Gtk.FileDialog({title: 'Scegli la cartella degli sfondi'});
            dlg.select_folder(window, null, (d, res) => {
                try {
                    const f = d.select_folder_finish(res);
                    let p = f.get_path();
                    const home = GLib.get_home_dir();
                    if (p.startsWith(home))
                        p = '~' + p.slice(home.length);
                    s.set_string('wallpaper-dir', p);
                    dirRow.subtitle = p;
                } catch (_) {}
            });
        });
        dirRow.add_suffix(pick);
        src.add(dirRow);

        const lock = new Adw.SwitchRow({title: 'Applica anche alla schermata di blocco'});
        s.bind('apply-lockscreen', lock, 'active', Gio.SettingsBindFlags.DEFAULT);
        src.add(lock);

        // ── aspetto
        const look = new Adw.PreferencesGroup({title: 'Aspetto'});
        page.add(look);

        const radius = new Adw.SpinRow({
            title: 'Raggio angoli',
            adjustment: new Gtk.Adjustment({lower: 0, upper: 64, step_increment: 1}),
        });
        s.bind('corner-radius', radius, 'value', Gio.SettingsBindFlags.DEFAULT);
        look.add(radius);

        const width = new Adw.SpinRow({
            title: 'Larghezza anteprime',
            subtitle: 'px, rapporto 16:9',
            adjustment: new Gtk.Adjustment({lower: 120, upper: 600, step_increment: 10}),
        });
        s.bind('thumb-width', width, 'value', Gio.SettingsBindFlags.DEFAULT);
        look.add(width);

        // ── finestra di scelta
        const win = new Adw.PreferencesGroup({title: 'Finestra di scelta'});
        page.add(win);

        win.add(this._comboRow(s, 'picker-mode', 'Visualizzazione', MODES, 'Nel picker si cambia con F'));
        win.add(this._comboRow(s, 'picker-layout', 'Stile', LAYOUTS, 'Nel picker si cambia con V'));
        win.add(this._comboRow(s, 'picker-animation', 'Apertura e chiusura', PANEL_ANIMATIONS));
        win.add(this._comboRow(s, 'thumb-animation', 'Entrata delle anteprime', THUMB_ANIMATIONS));

        const bw = new Adw.SpinRow({
            title: 'Spessore bordo',
            subtitle: 'px, 0 = nessun bordo',
            adjustment: new Gtk.Adjustment({lower: 0, upper: 12, step_increment: 1}),
        });
        s.bind('panel-border-width', bw, 'value', Gio.SettingsBindFlags.DEFAULT);
        win.add(bw);
        win.add(this._colorRow(s, 'panel-border-color', 'Colore bordo'));
        win.add(this._colorRow(s, 'highlight-color', 'Colore evidenziazione',
            'Anteprima selezionata, monitor attivi e pulsante «Tutti»'));

        const op = new Adw.SpinRow({
            title: 'Opacità del riquadro',
            subtitle: '%, 100 = sfondo pieno',
            adjustment: new Gtk.Adjustment({lower: 0, upper: 100, step_increment: 5}),
        });
        s.bind('panel-opacity', op, 'value', Gio.SettingsBindFlags.DEFAULT);
        win.add(op);
        const blur = new Adw.SwitchRow({
            title: 'Riquadro sfocato',
            subtitle: 'Sfoca quel che si vede attraverso il riquadro',
        });
        s.bind('blur-background', blur, 'active', Gio.SettingsBindFlags.DEFAULT);
        win.add(blur);
        const bms = new Adw.SwitchRow({
            title: 'Blur di Blur my Shell',
            subtitle: 'Se BMS è attivo usa le sue impostazioni dei popup; spento usa il blur di GNOME',
        });
        s.bind('blur-with-bms', bms, 'active', Gio.SettingsBindFlags.DEFAULT);
        s.bind('blur-background', bms, 'sensitive', Gio.SettingsBindFlags.GET);
        win.add(bms);

        // ── transizione
        const fx = new Adw.PreferencesGroup({title: 'Comparsa del nuovo sfondo'});
        page.add(fx);
        fx.add(this._comboRow(s, 'transition-effect', 'Effetto', EFFECTS, 'Nel picker si cambia con E'));
        const origin = this._comboRow(s, 'transition-origin', 'Punto di partenza', ORIGINS,
            'Cerchi, iride, nido d\'ape, goccia');
        fx.add(origin);
        const angle = new Adw.SpinRow({
            title: 'Direzione',
            subtitle: 'gradi: 0 = verso destra, 90 = verso il basso (tendina inclinata, onda, strisce, veneziana)',
            adjustment: new Gtk.Adjustment({lower: 0, upper: 359, step_increment: 15, page_increment: 45}),
        });
        s.bind('transition-angle', angle, 'value', Gio.SettingsBindFlags.DEFAULT);
        fx.add(angle);

        const dur = new Adw.SpinRow({
            title: 'Durata',
            subtitle: 'millisecondi',
            adjustment: new Gtk.Adjustment({lower: 150, upper: 3000, step_increment: 50, page_increment: 250}),
        });
        s.bind('transition-duration', dur, 'value', Gio.SettingsBindFlags.DEFAULT);
        fx.add(dur);
        const syncFx = () => {
            const effect = s.get_string('transition-effect');
            dur.sensitive = effect !== 'none';
            origin.sensitive = ORIGIN_EFFECTS.includes(effect);
            angle.sensitive = ANGLE_EFFECTS.includes(effect);
        };
        syncFx();
        s.connect('changed::transition-effect', syncFx);

        const ind = new Adw.SwitchRow({title: 'Icona nella barra', subtitle: 'Clic sinistro: picker — destro: preferenze'});
        s.bind('show-indicator', ind, 'active', Gio.SettingsBindFlags.DEFAULT);
        look.add(ind);

        // ── scorciatoia
        const keys = new Adw.PreferencesGroup({title: 'Scorciatoia'});
        page.add(keys);
        const kb = new Adw.EntryRow({title: 'Apri picker (es. <Super>w)', show_apply_button: true});
        kb.text = s.get_strv('toggle-picker')[0] ?? '';
        kb.connect('apply', () => {
            const v = kb.text.trim();
            s.set_strv('toggle-picker', v ? [v] : []);
        });
        keys.add(kb);
    }

    // Riga a scelta legata a una chiave; options: [[id, nome], ...]
    _comboRow(s, key, title, options, subtitle = '') {
        const row = new Adw.ComboRow({title, subtitle, model: Gtk.StringList.new(options.map(o => o[1]))});
        const sync = () => (row.selected = Math.max(0, options.findIndex(o => o[0] === s.get_string(key))));
        sync();
        s.connect(`changed::${key}`, sync);
        row.connect('notify::selected', () => {
            const id = options[row.selected]?.[0];
            if (id && id !== s.get_string(key))
                s.set_string(key, id);
        });
        return row;
    }

    _colorRow(s, key, title, subtitle = null) {
        const row = new Adw.ActionRow({title, subtitle});
        const btn = new Gtk.ColorDialogButton({
            valign: Gtk.Align.CENTER,
            dialog: new Gtk.ColorDialog({title, with_alpha: true}),
        });
        const load = () => {
            const c = new Gdk.RGBA();
            if (c.parse(s.get_string(key)))
                btn.rgba = c;
        };
        load();
        btn.connect('notify::rgba', () => {
            const v = btn.rgba.to_string();
            if (v !== s.get_string(key))
                s.set_string(key, v);
        });
        const reset = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            tooltip_text: 'Ripristina predefinito',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        reset.connect('clicked', () => {
            s.reset(key);
            load();
        });
        row.add_suffix(reset);
        row.add_suffix(btn);
        row.activatable_widget = btn;
        return row;
    }
}
