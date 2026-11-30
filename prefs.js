import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const EASINGS = [
    ['ease-out-quad', 'Morbida'],
    ['ease-out-cubic', 'Standard'],
    ['ease-out-quint', 'Decisa'],
    ['ease-out-expo', 'Scattante'],
    ['ease-out-back', 'Con rimbalzo'],
];

export default class MenuSwitchAnimationPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;

        const page = new Adw.PreferencesPage();
        const group = new Adw.PreferencesGroup({
            title: 'Animazione di apertura',
            description: 'Vale per tutti i menù della barra superiore. Le modifiche si vedono alla prossima apertura.',
        });
        page.add(group);

        const spin = (key, title, subtitle, lower, upper, step) => {
            const row = new Adw.SpinRow({
                title,
                subtitle,
                adjustment: new Gtk.Adjustment({lower, upper, step_increment: step, page_increment: step * 5}),
            });
            row.value = settings.get_int(key);
            row.connect('notify::value', () => {
                const v = Math.round(row.value);
                if (settings.get_int(key) !== v)
                    settings.set_int(key, v);
            });
            settings.connect(`changed::${key}`, () => {
                if (Math.round(row.value) !== settings.get_int(key))
                    row.value = settings.get_int(key);
            });
            group.add(row);
        };

        spin('duration', 'Durata', 'Millisecondi; più basso è più veloce (GNOME usa 150)', 0, 1000, 10);
        spin('distance', 'Scorrimento', 'Pixel di cui il menù scende mentre appare', 0, 80, 1);
        spin('scale', 'Scala iniziale', 'Percento; 100 vuol dire nessuno zoom', 50, 100, 1);

        const model = new Gtk.StringList();
        EASINGS.forEach(([, label]) => model.append(label));
        const combo = new Adw.ComboRow({
            title: 'Curva',
            subtitle: "Come rallenta l'animazione verso la fine",
            model,
        });
        const sync = () => {
            const i = EASINGS.findIndex(([id]) => id === settings.get_string('easing'));
            combo.selected = i < 0 ? 1 : i;
        };
        sync();
        combo.connect('notify::selected', () => {
            const id = EASINGS[combo.selected]?.[0];
            if (id && settings.get_string('easing') !== id)
                settings.set_string('easing', id);
        });
        settings.connect('changed::easing', sync);
        group.add(combo);

        const reset = new Adw.PreferencesGroup();
        const button = new Gtk.Button({label: 'Ripristina valori predefiniti', halign: Gtk.Align.CENTER});
        button.add_css_class('pill');
        button.connect('clicked', () => {
            ['duration', 'distance', 'scale', 'easing'].forEach(k => settings.reset(k));
        });
        reset.add(button);
        page.add(reset);

        window.add(page);
    }
}
