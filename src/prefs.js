// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 Paolo Calosso
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

// Labels are translated when the window is built, not at import time.
const SIZES = ['small', 'standard', 'large'];
const sizeLabel = id => ({small: _('Small'), standard: _('Standard'), large: _('Large')})[id];

export default class ShellDesktopIconsPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        this.initTranslations();
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({icon_name: 'user-desktop-symbolic'});
        window.add(page);

        const look = new Adw.PreferencesGroup({title: _('Appearance')});
        page.add(look);

        const size = new Adw.ComboRow({
            title: _('Icon size'),
            model: Gtk.StringList.new(SIZES.map(sizeLabel)),
        });
        const current = SIZES.indexOf(settings.get_string('icon-size'));
        size.selected = current < 0 ? 1 : current;
        size.connect('notify::selected', () => {
            settings.set_string('icon-size', SIZES[size.selected]);
        });
        look.add(size);

        const show = new Adw.PreferencesGroup({title: _('Show on the desktop')});
        page.add(show);
        for (const [key, title, subtitle] of [
            ['show-home', _('Home folder'), null],
            ['show-trash', _('Trash'), null],
            ['show-volumes', _('Mounted drives'), _('USB drives, network shares, FUSE mounts')],
            ['show-hidden', _('Hidden files'), _('Files starting with a dot and backup files')],
        ]) {
            const row = new Adw.SwitchRow({title});
            if (subtitle)
                row.subtitle = subtitle;
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            show.add(row);
        }

        const reset = new Adw.PreferencesGroup({title: _('Icon positions')});
        page.add(reset);
        const lockRow = new Adw.SwitchRow({
            title: _('Lock icon positions'),
            subtitle: _('Icons can still be dropped onto folders, drives and the Trash'),
        });
        settings.bind('lock-positions', lockRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        reset.add(lockRow);

        const resetRow = new Adw.ActionRow({
            title: _('Forget icon positions of Home, Trash and drives'),
            subtitle: _('Files keep theirs: use “Arrange Icons” on the desktop to reset everything'),
        });
        const button = new Gtk.Button({label: _('Reset'), valign: Gtk.Align.CENTER});
        button.connect('clicked', () => settings.set_string('special-positions', '{}'));
        resetRow.add_suffix(button);
        reset.add(resetRow);
    }
}
