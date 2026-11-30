import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {PRESETS, makeBezier, parseBezier} from './bezier.js';

const STYLES = [
    ['popin', 'Popin (scala + dissolvenza)'],
    ['slide', 'Slide (dal bordo più vicino)'],
    ['slidefade', 'Slidefade (breve scorrimento + dissolvenza)'],
    ['fade', 'Fade (solo dissolvenza)'],
    ['default', 'Animazione di GNOME'],
];

const MINIMIZE_STYLES = [
    ['dock', 'Dock (si rimpicciolisce verso l\'icona)'],
    ...STYLES,
];

const MAXIMIZE_STYLES = [
    ['morph', 'Morph (stile Hyprland windowsMove)'],
    ['default', 'Animazione di GNOME'],
];

export default class HyprMotionPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(620, 820);

        const page = new Adw.PreferencesPage({
            title: 'Animazioni',
            icon_name: 'preferences-desktop-appearance-symbolic',
        });
        page.add(this._section(settings, 'open', 'Apertura finestre',
            'Come compare una finestra nuova.', STYLES));
        page.add(this._section(settings, 'close', 'Chiusura finestre',
            'Come sparisce una finestra chiusa.', STYLES));
        page.add(this._section(settings, 'minimize', 'Riduzione a icona',
            'Come sparisce una finestra ridotta a icona.', MINIMIZE_STYLES));
        page.add(this._section(settings, 'unminimize', 'Ripristino',
            'Come ricompare una finestra ridotta a icona.',
            [['same', 'Come la riduzione, al contrario'], ...MINIMIZE_STYLES]));
        page.add(this._section(settings, 'maximize', 'Massimizzazione',
            'Massimizza, ripristina, affiancamento e schermo intero.', MAXIMIZE_STYLES));

        const params = new Adw.PreferencesGroup({title: 'Parametri degli effetti'});
        params.add(this._spin(settings, 'popin-percent', 'Scala iniziale popin (%)',
            'Hyprland: popin 80%', 10, 100, 5));
        params.add(this._spin(settings, 'slidefade-percent', 'Distanza slidefade (%)',
            'Quota della distanza dal bordo', 0, 100, 5));
        params.add(this._spin(settings, 'maximize-fade-percent',
            'Dissolvenza morph (%)',
            'Parte della massimizzazione in cui sfuma il vecchio contenuto', 1, 100, 5));
        page.add(params);

        window.add(page);
    }

    _section(settings, prefix, title, description, styles) {
        const group = new Adw.PreferencesGroup({title, description});

        // Style
        const styleRow = new Adw.ComboRow({
            title: 'Stile',
            model: Gtk.StringList.new(styles.map(s => s[1])),
        });
        const styleKey = `${prefix}-style`;
        const syncStyle = () => {
            const i = styles.findIndex(s => s[0] === settings.get_string(styleKey));
            styleRow.selected = Math.max(0, i);
        };
        syncStyle();
        styleRow.connect('notify::selected', () =>
            settings.set_string(styleKey, styles[styleRow.selected][0]));
        settings.connect(`changed::${styleKey}`, syncStyle);
        group.add(styleRow);

        // Duration
        group.add(this._spin(settings, `${prefix}-duration`, 'Durata (ms)',
            null, 50, 2000, 10));

        // Bezier: preset + free entry + preview
        const bezierKey = `${prefix}-bezier`;
        const presetRow = new Adw.ComboRow({
            title: 'Curva predefinita',
            model: Gtk.StringList.new([...PRESETS.map(p => p[0]), 'Personalizzata']),
        });
        const entry = new Adw.EntryRow({
            title: 'Curva bezier (x1, y1, x2, y2)',
            show_apply_button: true,
        });
        const preview = new CurvePreview();

        let syncing = false;
        const syncBezier = () => {
            syncing = true;
            const text = settings.get_string(bezierKey);
            entry.text = text;
            entry.remove_css_class('error');
            const pts = parseBezier(text);
            const idx = PRESETS.findIndex(p =>
                JSON.stringify(parseBezier(p[1])) === JSON.stringify(pts));
            presetRow.selected = idx >= 0 ? idx : PRESETS.length;
            preview.setPoints(pts);
            syncing = false;
        };
        syncBezier();
        settings.connect(`changed::${bezierKey}`, syncBezier);

        presetRow.connect('notify::selected', () => {
            if (syncing || presetRow.selected >= PRESETS.length)
                return;
            settings.set_string(bezierKey, PRESETS[presetRow.selected][1]);
        });
        entry.connect('changed', () => {
            if (syncing)
                return;
            const ok = parseBezier(entry.text) !== null;
            if (ok)
                entry.remove_css_class('error');
            else
                entry.add_css_class('error');
        });
        entry.connect('apply', () => {
            const pts = parseBezier(entry.text);
            if (pts)
                settings.set_string(bezierKey, pts.join(', '));
        });

        group.add(presetRow);
        group.add(entry);

        const previewRow = new Adw.PreferencesRow({activatable: false});
        const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 6,
            margin_top: 10, margin_bottom: 10, margin_start: 12, margin_end: 12,
        });
        box.append(preview);
        const play = new Gtk.Button({
            label: 'Anteprima',
            halign: Gtk.Align.END,
            css_classes: ['pill'],
        });
        play.connect('clicked', () =>
            preview.play(settings.get_int(`${prefix}-duration`),
                prefix === 'close' || prefix === 'minimize',
                prefix === 'maximize' ? 0.6 : settings.get_int('popin-percent') / 100,
                prefix === 'maximize'));
        box.append(play);
        previewRow.set_child(box);
        group.add(previewRow);

        return group;
    }

    _styleRow(settings, key, title, styles) {
        const row = new Adw.ComboRow({
            title,
            model: Gtk.StringList.new(styles.map(s => s[1])),
        });
        const sync = () => {
            const i = styles.findIndex(s => s[0] === settings.get_string(key));
            row.selected = Math.max(0, i);
        };
        sync();
        row.connect('notify::selected', () => {
            const id = styles[row.selected][0];
            if (settings.get_string(key) !== id)
                settings.set_string(key, id);
        });
        settings.connect(`changed::${key}`, sync);
        return row;
    }

    _spin(settings, key, title, subtitle, lower, upper, step) {
        const row = new Adw.SpinRow({
            title,
            subtitle: subtitle ?? '',
            adjustment: new Gtk.Adjustment({lower, upper, step_increment: step}),
        });
        settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }
}

// Draws the curve (with room for overshoot) and, during preview, a little
// "window" that does a popin with that curve.
const CurvePreview = GObject.registerClass(
class CurvePreview extends Gtk.DrawingArea {
    constructor() {
        super({content_height: 170, hexpand: true});
        this._points = null;
        this._curve = null;
        this._t = -1;      // time progress of the preview, -1 = idle
        this._closing = false;
        this._s0 = 0.8;
        this.set_draw_func((_a, cr, w, h) => this._draw(cr, w, h));
    }

    setPoints(points) {
        this._points = points;
        this._curve = points ? makeBezier(points) : null;
        this.queue_draw();
    }

    play(duration, closing, startScale, morph = false) {
        this._s0 = startScale;
        this._morph = morph;
        if (!this._curve)
            return;
        this._closing = closing;
        this._animation?.reset();
        const target = Adw.CallbackAnimationTarget.new(v => {
            this._t = v;
            this.queue_draw();
        });
        this._animation = new Adw.TimedAnimation({
            widget: this, value_from: 0, value_to: 1, duration,
            easing: Adw.Easing.LINEAR, target,
        });
        this._animation.connect('done', () => {
            this._t = -1;
            this.queue_draw();
        });
        this._animation.play();
    }

    _draw(cr, w, h) {
        const fg = this.get_color();
        const graphW = Math.min(w * 0.55, 260);
        const pad = 8;
        // y range -0.25 .. 1.25 so overshoot stays visible
        const X = x => pad + x * (graphW - 2 * pad);
        const Y = y => h - pad - ((y + 0.25) / 1.5) * (h - 2 * pad);

        // reference lines at 0 and 1
        cr.setSourceRGBA(fg.red, fg.green, fg.blue, 0.2);
        cr.setLineWidth(1);
        for (const y of [0, 1]) {
            cr.moveTo(X(0), Y(y));
            cr.lineTo(X(1), Y(y));
        }
        cr.stroke();

        if (this._curve) {
            cr.setSourceRGBA(fg.red, fg.green, fg.blue, 0.9);
            cr.setLineWidth(2);
            cr.moveTo(X(0), Y(0));
            for (let i = 1; i <= 100; i++)
                cr.lineTo(X(i / 100), Y(this._curve(i / 100)));
            cr.stroke();
        }

        // preview "window"
        if (this._curve && this._t >= 0) {
            const e = this._curve(this._t);
            const v = this._closing ? 1 - e : e;

            cr.setSourceRGBA(0.95, 0.75, 0.2, 1);
            cr.arc(X(this._t), Y(e), 4, 0, 2 * Math.PI);
            cr.fill();

            const s = this._s0 + (1 - this._s0) * v;
            const bw = 120 * s, bh = 80 * s;
            const cx = graphW + (w - graphW) / 2, cy = h / 2;
            const alpha = this._morph ? 1 : Math.min(1, Math.max(0, v));
            cr.setSourceRGBA(0.51, 0.65, 0.6, alpha);
            roundedRect(cr, cx - bw / 2, cy - bh / 2, bw, bh, 10 * s);
            cr.fill();
        }
        cr.$dispose();
    }
});

function roundedRect(cr, x, y, w, h, r) {
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
    cr.closePath();
}
