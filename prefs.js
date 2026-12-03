import Adw from 'gi://Adw';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {PRESETS, makeBezier, parseBezier} from './bezier.js';
import {HYPR_KEYS, openHyprSettings, readHyprOpen} from './hyprsync.js';

const STYLES = [
    ['classic', 'Classico (scorrimento + scala + dissolvenza)'],
    ['popin', 'Popin (scala + dissolvenza)'],
    ['slide', 'Slide (scorrimento dalla barra)'],
    ['slidefade', 'Slidefade (scorrimento + dissolvenza)'],
    ['fade', 'Fade (solo dissolvenza)'],
];
const styleLabel = id => (STYLES.find(s => s[0] === id) ?? STYLES[0])[1].split(' (')[0];

export default class MenuSwitchAnimationPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const hypr = openHyprSettings();
        window._settings = settings;
        window._hypr = hypr;
        window.set_default_size(600, 860);

        const page = new Adw.PreferencesPage();

        // ---- sincronizzazione ----------------------------------------
        const syncGroup = new Adw.PreferencesGroup({
            title: 'Hypr Motion',
            description: hypr
                ? "Effetto, curva e scala possono seguire l'apertura delle finestre di Hypr Motion, anche quando la cambi."
                : 'Hypr Motion non risulta installata: i menù usano le impostazioni qui sotto.',
        });
        const syncRow = new Adw.SwitchRow({
            title: 'Segui Hypr Motion',
            subtitle: "Effetto, curva bezier e scala iniziale dall'apertura finestre",
            sensitive: !!hypr,
        });
        settings.bind('sync-hypr-motion', syncRow, 'active', 0);
        syncGroup.add(syncRow);

        const syncDurationRow = new Adw.SwitchRow({
            title: 'Anche la durata',
            subtitle: 'Le finestre durano di più dei menù: di solito conviene lasciarla spenta',
        });
        settings.bind('sync-duration', syncDurationRow, 'active', 0);
        syncGroup.add(syncDurationRow);

        const statusRow = new Adw.ActionRow({title: 'Valori di Hypr Motion'});
        statusRow.add_css_class('property');
        syncGroup.add(statusRow);
        page.add(syncGroup);

        // ---- animazione ----------------------------------------------
        const group = new Adw.PreferencesGroup({
            title: 'Animazione di apertura',
            description: 'Vale per tutti i menù della barra superiore (e per ArcMenu, se lo includi). Le modifiche si vedono alla prossima apertura.',
        });
        page.add(group);

        const styleRow = new Adw.ComboRow({
            title: 'Effetto',
            model: Gtk.StringList.new(STYLES.map(s => s[1])),
        });
        const syncStyle = () => {
            const i = STYLES.findIndex(s => s[0] === settings.get_string('style'));
            styleRow.selected = Math.max(0, i);
        };
        syncStyle();
        styleRow.connect('notify::selected', () => {
            const id = STYLES[styleRow.selected]?.[0];
            if (id && settings.get_string('style') !== id)
                settings.set_string('style', id);
        });
        settings.connect('changed::style', syncStyle);
        group.add(styleRow);

        const durationRow = this._spin(settings, 'duration', 'Durata',
            'Millisecondi; più basso è più veloce (GNOME usa 150)', 0, 1000, 10);
        group.add(durationRow);
        const distanceRow = this._spin(settings, 'distance', 'Scorrimento',
            'Pixel di cui il menù arriva dalla barra (Classico, Slide, Slidefade)', 0, 80, 1);
        group.add(distanceRow);
        const scaleRow = this._spin(settings, 'scale', 'Scala iniziale',
            'Percento; 100 vuol dire nessuno zoom (Classico, Popin)', 10, 100, 1);
        group.add(scaleRow);

        const gapRow = this._spin(settings, 'gap', 'Distanza dalla barra',
            'Pixel tra il menù e la barra; -1 usa quella del tema', -1, 40, 1);
        group.add(gapRow);

        // curva: preset + campo libero + anteprima
        const arcRow = new Adw.SwitchRow({
            title: 'Anche ArcMenu',
            subtitle: 'Il menù principale di ArcMenu e il menù contestuale del suo pulsante',
        });
        settings.bind('include-arcmenu', arcRow, 'active', 0);
        group.add(arcRow);

        const desktopRow = new Adw.SwitchRow({
            title: 'Anche i menù del desktop',
            subtitle: 'Il menù contestuale di Shell Desktop Icons (desktop e icone)',
        });
        settings.bind('include-desktop-menus', desktopRow, 'active', 0);
        group.add(desktopRow);

        const presetRow = new Adw.ComboRow({
            title: 'Curva predefinita',
            model: Gtk.StringList.new([...PRESETS.map(p => p[0]), 'Personalizzata']),
        });
        const entry = new Adw.EntryRow({
            title: 'Curva bezier (x1, y1, x2, y2)',
            show_apply_button: true,
        });
        let syncing = false;
        const syncBezier = () => {
            syncing = true;
            const text = settings.get_string('bezier');
            entry.text = text;
            entry.remove_css_class('error');
            const pts = parseBezier(text);
            const idx = PRESETS.findIndex(p =>
                JSON.stringify(parseBezier(p[1])) === JSON.stringify(pts));
            presetRow.selected = idx >= 0 ? idx : PRESETS.length;
            syncing = false;
        };
        syncBezier();
        settings.connect('changed::bezier', syncBezier);
        presetRow.connect('notify::selected', () => {
            if (syncing || presetRow.selected >= PRESETS.length)
                return;
            settings.set_string('bezier', PRESETS[presetRow.selected][1]);
        });
        entry.connect('changed', () => {
            if (syncing)
                return;
            if (parseBezier(entry.text))
                entry.remove_css_class('error');
            else
                entry.add_css_class('error');
        });
        entry.connect('apply', () => {
            const pts = parseBezier(entry.text);
            if (pts)
                settings.set_string('bezier', pts.join(', '));
        });
        group.add(presetRow);
        group.add(entry);

        const preview = new MenuPreview();
        const previewRow = new Adw.PreferencesRow({activatable: false});
        const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 6,
            margin_top: 10, margin_bottom: 10, margin_start: 12, margin_end: 12,
        });
        box.append(preview);
        const play = new Gtk.Button({label: 'Anteprima', halign: Gtk.Align.END, css_classes: ['pill']});
        box.append(play);
        previewRow.set_child(box);
        group.add(previewRow);

        // ---- valori effettivi (propri o di Hypr Motion) ----------------
        const effective = () => {
            const p = {
                style: settings.get_string('style'),
                duration: settings.get_int('duration'),
                distance: settings.get_int('distance'),
                scale: settings.get_int('scale'),
                gap: settings.get_int('gap'),
                bezier: settings.get_string('bezier'),
            };
            const synced = hypr && settings.get_boolean('sync-hypr-motion');
            if (synced) {
                const h = readHyprOpen(hypr);
                Object.assign(p, {style: h.style, bezier: h.bezier, scale: h.scale});
                if (settings.get_boolean('sync-duration'))
                    p.duration = h.duration;
            }
            return {p, synced};
        };

        const refresh = () => {
            const {p, synced} = effective();
            const durationSynced = synced && settings.get_boolean('sync-duration');
            // quel che arriva da Hypr Motion non si modifica qui
            styleRow.sensitive = !synced;
            scaleRow.sensitive = !synced;
            presetRow.sensitive = !synced;
            entry.sensitive = !synced;
            durationRow.sensitive = !durationSynced;
            syncDurationRow.sensitive = !!synced;

            if (hypr) {
                const h = readHyprOpen(hypr);
                statusRow.subtitle = `${styleLabel(h.style)} · curva ${h.bezier} · scala ${h.scale}% · ${h.duration} ms`;
            } else {
                statusRow.subtitle = 'non disponibili';
            }
            statusRow.visible = !!hypr;
            preview.setPoints(parseBezier(p.bezier));
        };
        refresh();
        settings.connect('changed', refresh);
        if (hypr)
            HYPR_KEYS.forEach(k => hypr.connect(`changed::${k}`, refresh));

        play.connect('clicked', () => {
            const {p} = effective();
            preview.play(p);
        });

        const reset = new Adw.PreferencesGroup();
        const button = new Gtk.Button({label: 'Ripristina valori predefiniti', halign: Gtk.Align.CENTER});
        button.add_css_class('pill');
        button.connect('clicked', () => {
            ['style', 'duration', 'distance', 'scale', 'gap', 'bezier', 'include-arcmenu', 'include-desktop-menus', 'sync-hypr-motion', 'sync-duration']
                .forEach(k => settings.reset(k));
        });
        reset.add(button);
        page.add(reset);

        window.add(page);
    }

    _spin(settings, key, title, subtitle, lower, upper, step) {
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
        return row;
    }
}

// La curva (con spazio per il rimbalzo) e, durante l'anteprima, una barra con
// un piccolo menù che si apre con l'effetto scelto.
const MenuPreview = GObject.registerClass(
class MenuPreview extends Gtk.DrawingArea {
    constructor() {
        super({content_height: 170, hexpand: true});
        this._curve = null;
        this._t = -1;
        this._p = null;
        this.set_draw_func((_a, cr, w, h) => this._draw(cr, w, h));
    }

    setPoints(points) {
        this._curve = points ? makeBezier(points) : null;
        this.queue_draw();
    }

    play(p) {
        this._p = {...p};
        const points = parseBezier(p.bezier);
        if (!points)
            return;
        this._curve = makeBezier(points);
        this._animation?.reset();
        const target = Adw.CallbackAnimationTarget.new(v => {
            this._t = v;
            this.queue_draw();
        });
        this._animation = new Adw.TimedAnimation({
            widget: this, value_from: 0, value_to: 1,
            duration: Math.max(1, p.duration),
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
        const X = x => pad + x * (graphW - 2 * pad);
        const Y = y => h - pad - ((y + 0.25) / 1.5) * (h - 2 * pad);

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

        // la "barra" in alto a destra del grafico
        const areaX = graphW + 16, areaW = w - areaX - 8;
        if (areaW > 60) {
            cr.setSourceRGBA(fg.red, fg.green, fg.blue, 0.25);
            roundedRect(cr, areaX, 10, areaW, 16, 8);
            cr.fill();
        }

        if (this._curve && this._t >= 0 && this._p && areaW > 60) {
            const v = this._curve(this._t);
            cr.setSourceRGBA(0.95, 0.75, 0.2, 1);
            cr.arc(X(this._t), Y(v), 4, 0, 2 * Math.PI);
            cr.fill();

            const {style, distance, scale} = this._p;
            const useScale = style === 'classic' || style === 'popin';
            const useSlide = style === 'classic' || style === 'slide' || style === 'slidefade';
            const useFade = style !== 'slide';
            const s = useScale ? scale / 100 + (1 - scale / 100) * v : 1;
            const ty = useSlide ? -distance * (1 - v) : 0;
            const alpha = useFade ? Math.min(1, Math.max(0, v)) : 1;

            // menù appeso sotto la barra, scalato dal bordo superiore
            const mw = Math.min(110, areaW * 0.7) * s, mh = 90 * s;
            const gap = Math.max(0, this._p.gap ?? 4);
            const cx = areaX + areaW / 2, top = 26 + gap + ty;
            cr.setSourceRGBA(0.51, 0.65, 0.6, alpha);
            roundedRect(cr, cx - mw / 2, top, mw, mh, 10 * s);
            cr.fill();
        }
        cr.$dispose();
    }
});

function roundedRect(cr, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
    cr.closePath();
}
