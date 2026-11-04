import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const SIZES = [
    ['small', 'Small'],
    ['standard', 'Standard'],
    ['large', 'Large'],
];

export default class ShellDesktopIconsPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({icon_name: 'user-desktop-symbolic'});
        window.add(page);

        const look = new Adw.PreferencesGroup({title: 'Appearance'});
        page.add(look);

        const size = new Adw.ComboRow({
            title: 'Icon size',
            model: Gtk.StringList.new(SIZES.map(([, label]) => label)),
        });
        const current = SIZES.findIndex(([id]) => id === settings.get_string('icon-size'));
        size.selected = current < 0 ? 1 : current;
        size.connect('notify::selected', () => {
            settings.set_string('icon-size', SIZES[size.selected][0]);
        });
        look.add(size);

        const show = new Adw.PreferencesGroup({title: 'Show on the desktop'});
        page.add(show);
        for (const [key, title, subtitle] of [
            ['show-home', 'Home folder', null],
            ['show-trash', 'Trash', null],
            ['show-volumes', 'Mounted drives', 'USB drives, network shares, FUSE mounts'],
            ['show-hidden', 'Hidden files', 'Files starting with a dot and backup files'],
        ]) {
            const row = new Adw.SwitchRow({title});
            if (subtitle)
                row.subtitle = subtitle;
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            show.add(row);
        }

        const reset = new Adw.PreferencesGroup();
        page.add(reset);
        const resetRow = new Adw.ActionRow({
            title: 'Forget icon positions of Home, Trash and drives',
            subtitle: 'Files keep theirs: use “Arrange Icons” on the desktop to reset everything',
        });
        const button = new Gtk.Button({label: 'Reset', valign: Gtk.Align.CENTER});
        button.connect('clicked', () => settings.set_string('special-positions', '{}'));
        resetRow.add_suffix(button);
        reset.add(resetRow);
    }
}
