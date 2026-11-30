import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import Adw from 'gi://Adw';
import GLib from 'gi://GLib';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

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
}
