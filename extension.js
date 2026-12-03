// Menu Switch Animation — OPR Torino
//
// GNOME Shell anima un menù della barra (BoxPointer, 150 ms fissi) solo
// quando lo si apre da zero; passando direttamente da un menù all'altro il
// nuovo menù usa la sola dissolvenza. In più lo scorrimento dipende da
// -arrow-rise del tema, che Global Menu azzera quando nasconde la freccia.
//
// Qui ogni menù gestito da Main.panel.menuManager viene aperto senza
// l'animazione di GNOME e animato da noi, sempre allo stesso modo. La
// chiusura resta quella di GNOME.
//
// Dalla versione 3 l'animazione usa lo stesso motore di Hypr Motion: una
// Clutter.Timeline sul frame clock del menù, con la curva bezier applicata
// in JS, così si possono usare anche curve con rimbalzo (y oltre 1). Gli
// effetti sono quelli di Hypr Motion adattati ai menù, e con
// "sync-hypr-motion" effetto, curva e scala vengono dall'apertura finestre
// di Hypr Motion e la seguono quando cambia.
//
// Anche ArcMenu (menù principale e menù contestuale del pulsante) usa un
// BoxPointer, ma ogni pulsante ha un suo PopupMenuManager privato invece di
// Main.panel.menuManager: i suoi menù si prendono tra i figli di uiGroup, dove
// ArcMenu li aggiunge, e quando li registra nel proprio gestore.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {makeBezier, parseBezier} from './bezier.js';
import {HYPR_UUID, HYPR_KEYS, openHyprSettings, readHyprOpen} from './hyprsync.js';

const FALLBACK_BEZIER = '0.33, 1, 0.68, 1';

// Le curve fisse della versione 2, per migrare chi le aveva cambiate.
const EASING_TO_BEZIER = {
    'ease-out-quad': '0.5, 1, 0.89, 1',
    'ease-out-cubic': '0.33, 1, 0.68, 1',
    'ease-out-quint': '0.22, 1, 0.36, 1',
    'ease-out-expo': '0.16, 1, 0.3, 1',
    'ease-out-back': '0.34, 1.56, 0.64, 1',
};

const clamp01 = v => Math.min(1, Math.max(0, v));

// Distanza menù-barra: è la proprietà di tema -boxpointer-gap, che BoxPointer
// legge in _reposition(). La scriviamo nello stile in linea del BoxPointer,
// togliendo e rimettendo solo la nostra dichiarazione, così uno stile messo
// da altri resta com'è.
const GAP_RE = /\s*-boxpointer-gap\s*:[^;]*;?/g;

function setGap(actor, gap) {
    const current = actor.get_style() ?? '';
    const base = current.replace(GAP_RE, '').trim();
    let style = base;
    if (gap >= 0)
        style = `${base}${base && !base.endsWith(';') ? ';' : ''} -boxpointer-gap: ${gap}px;`.trim();
    // già com'è: niente set_style, che rifarebbe scattare notify::style
    if ((style || '') !== current.trim())
        actor.set_style(style || null);
}

// I menù di ArcMenu: il menù principale (ArcMenuArcMenu) e il menù
// contestuale del pulsante (ArcMenuArcMenuContextMenu).
const isArcMenu = menu => !!menu?.constructor?.name?.startsWith('ArcMenuArcMenu');
// Menù contestuali del desktop di Shell Desktop Icons: li crea ogni volta,
// con un proprio PopupMenuManager, e li segna con la classe sdi-menu
const isDesktopMenu = menu => !!menu?.actor?.has_style_class_name?.('sdi-menu');

export default class MenuSwitchAnimation extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._migrateEasing();

        this._manager = Main.panel.menuManager;
        this._wrapped = new Map();
        // menu -> animazione in corso
        this._running = new Map();

        this._hypr = null;
        this._hyprIds = [];
        this._settingsIds = [
            this._settings.connect('changed', (_s, key) => {
                if (key === 'sync-hypr-motion')
                    this._updateHyprLink();
                if (key === 'gap')
                    this._wrapped?.forEach((_ids, menu) => this._applyGap(menu));
                this._loadParams();
            }),
        ];
        this._updateHyprLink();
        this._loadParams();

        // Hypr Motion attivata o installata dopo di noi
        this._extStateId = Main.extensionManager.connect('extension-state-changed', (_m, ext) => {
            if (ext?.uuid === HYPR_UUID) {
                this._updateHyprLink();
                this._loadParams();
            }
        });

        this._manager._menus.forEach(menu => this._wrap(menu));

        // i menù aggiunti dopo (Global Menu li ricrea a ogni cambio di app)
        this._origAddMenu = this._manager.addMenu;
        const self = this;
        this._manager.addMenu = function (menu, ...args) {
            const result = self._origAddMenu.call(this, menu, ...args);
            self._wrap(menu);
            return result;
        };

        // ArcMenu: i menù che ci sono già, e quelli che crea dopo (li ricrea
        // quando cambiano le sue impostazioni o il layout)
        Main.uiGroup.get_children().forEach(child => {
            if (isArcMenu(child._delegate))
                this._wrap(child._delegate);
        });
        const proto = PopupMenu.PopupMenuManager.prototype;
        this._origProtoAddMenu = proto.addMenu;
        proto.addMenu = function (menu, ...args) {
            const result = self._origProtoAddMenu.call(this, menu, ...args);
            if (isArcMenu(menu) || isDesktopMenu(menu))
                self._wrap(menu);
            return result;
        };
    }

    disable() {
        for (const menu of [...this._running.keys()])
            this._stop(menu, 'abort');
        this._running = null;

        if (this._origProtoAddMenu) {
            PopupMenu.PopupMenuManager.prototype.addMenu = this._origProtoAddMenu;
            this._origProtoAddMenu = null;
        }
        if (this._manager) {
            delete this._manager.addMenu;
            if (this._manager.addMenu !== this._origAddMenu)
                this._manager.addMenu = this._origAddMenu;
        }
        for (const [menu, ids] of this._wrapped) {
            delete menu.open;
            try {
                if (menu._mswGapId)
                    menu._boxPointer.disconnect(menu._mswGapId);
                delete menu._mswGapId;
                setGap(menu._boxPointer, -1);
            } catch {}
            try {
                ids.forEach(id => menu.disconnect(id));
            } catch {}
        }
        this._wrapped?.clear();
        this._wrapped = null;

        Main.extensionManager.disconnect(this._extStateId);
        this._unlinkHypr();
        this._settingsIds.forEach(id => this._settings.disconnect(id));
        this._settingsIds = null;

        this._origAddMenu = null;
        this._manager = null;
        this._settings = null;
        this._params = null;
    }

    // ---- impostazioni ------------------------------------------------

    _migrateEasing() {
        const s = this._settings;
        if (s.get_user_value('bezier') !== null || s.get_user_value('easing') === null)
            return;
        const bezier = EASING_TO_BEZIER[s.get_string('easing')];
        if (bezier)
            s.set_string('bezier', bezier);
    }

    _unlinkHypr() {
        if (this._hypr)
            this._hyprIds.forEach(id => this._hypr.disconnect(id));
        this._hyprIds = [];
        this._hypr = null;
    }

    // Apre (o chiude) il collegamento alle impostazioni di Hypr Motion.
    _updateHyprLink() {
        this._unlinkHypr();
        if (!this._settings.get_boolean('sync-hypr-motion'))
            return;
        const ext = Main.extensionManager.lookup(HYPR_UUID);
        this._hypr = openHyprSettings(ext?.path ?? null);
        if (!this._hypr) {
            console.warn('menu-switch-animation: Hypr Motion not found, using own settings');
            return;
        }
        this._hyprIds = HYPR_KEYS.map(key =>
            this._hypr.connect(`changed::${key}`, () => this._loadParams()));
    }

    // Parametri effettivi dell'animazione: i propri, o quelli di Hypr Motion.
    _loadParams() {
        const s = this._settings;
        const p = {
            style: s.get_string('style'),
            duration: s.get_int('duration'),
            distance: s.get_int('distance'),
            scale: s.get_int('scale'),
            bezier: s.get_string('bezier'),
        };
        if (this._hypr) {
            const h = readHyprOpen(this._hypr);
            p.style = h.style;
            p.bezier = h.bezier;
            p.scale = h.scale;
            if (s.get_boolean('sync-duration'))
                p.duration = h.duration;
        }
        p.curve = makeBezier(parseBezier(p.bezier) ?? parseBezier(FALLBACK_BEZIER));
        this._params = p;
    }

    // ---- menù --------------------------------------------------------

    _wrap(menu) {
        if (!menu || this._wrapped.has(menu) || typeof menu.open !== 'function')
            return;
        if (!(menu.actor instanceof St.Widget) || !menu._boxPointer)
            return;

        const original = menu.open;
        const self = this;
        // open(animate): animate è una BoxPointer.PopupAnimation (FULL,
        // FADE...) o NONE/false quando non si vuole animazione
        menu.open = function (animate) {
            // prima di aprire, così la posizione la calcola già con la distanza
            self._applyGap(this);
            if (isArcMenu(this) && !self._settings.get_boolean('include-arcmenu'))
                return original.call(this, animate);
            if (isDesktopMenu(this) && !self._settings.get_boolean('include-desktop-menus'))
                return original.call(this, animate);

            const wanted = !(animate === false || animate === BoxPointer.PopupAnimation.NONE ||
                animate?.animate === false);
            const wasOpen = this.isOpen;
            const result = original.call(this, BoxPointer.PopupAnimation.NONE);
            // si anima solo se l'ha aperto davvero questa chiamata
            if (wanted && !wasOpen && this.isOpen)
                self._animate(this);
            return result;
        };

        const ids = [
            menu.connect('destroy', () => {
                delete menu._mswGapId;
                this._stop(menu, 'destroyed');
                this._wrapped?.delete(menu);
            }),
            // chiuso mentre si apre: GNOME fa la sua chiusura, noi ci fermiamo
            menu.connect('open-state-changed', (_m, open) => {
                if (!open)
                    this._stop(menu, 'close');
            }),
        ];
        this._wrapped.set(menu, ids);

        // Global Menu (alignPopupText) e altri riscrivono lo stile in linea
        // del BoxPointer con set_style(), cancellando la nostra distanza:
        // quando lo stile cambia la rimettiamo.
        menu._mswGapId = menu._boxPointer.connect('notify::style',
            () => this._applyGap(menu));
        this._applyGap(menu);
    }

    // gap -1: quella del tema. I menù del desktop si aprono dove si clicca,
    // non sotto la barra: niente distanza.
    _applyGap(menu) {
        if (!this._settings || isDesktopMenu(menu))
            return;
        try {
            setGap(menu._boxPointer, this._settings.get_int('gap'));
        } catch (e) {
            console.warn(`menu-switch-animation: gap: ${e.message}`);
        }
    }

    _animate(menu) {
        this._stop(menu, 'abort');

        const actor = menu.actor;
        const p = this._params;
        const {reducedMotion} = St.Settings.get();
        const motion = reducedMotion !== St.ReducedMotion.REDUCE;
        const style = motion ? p.style : 'fade';
        const apply = this._effect(menu, style, p);

        actor.remove_all_transitions();
        apply(0);

        if (p.duration <= 0) {
            apply(1);
            this._finish(actor, 'complete');
            return;
        }

        const timeline = new Clutter.Timeline({actor, duration: p.duration});
        const entry = {timeline, actor, safetyId: 0};
        timeline.connect('new-frame', () => apply(p.curve(timeline.get_progress())));
        timeline.connect('completed', () => this._stop(menu, 'complete'));
        // se il menù non riceve frame (monitor spento...) finiamo comunque
        entry.safetyId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, p.duration + 1000, () => {
            entry.safetyId = 0;
            this._stop(menu, 'abort');
            return GLib.SOURCE_REMOVE;
        });
        this._running.set(menu, entry);
        timeline.start();
    }

    // Ferma l'animazione del menù. how:
    //   'complete'  finita da sola: l'ultimo frame è già lo stato normale
    //   'close'     il menù si sta chiudendo: GNOME anima opacità e
    //               posizione, quindi si azzera solo la scala, che non tocca
    //   'abort'     interrotta (nuova apertura, disattivazione): tutto normale
    //   'destroyed' il menù non c'è più: niente da toccare
    _stop(menu, how) {
        const entry = this._running?.get(menu);
        if (!entry)
            return;
        this._running.delete(menu);
        if (entry.safetyId)
            GLib.source_remove(entry.safetyId);
        entry.timeline.stop();
        if (how !== 'destroyed')
            this._finish(entry.actor, how);
    }

    _finish(actor, how) {
        if (how === 'abort' || how === 'close') {
            actor.scale_x = 1;
            actor.scale_y = 1;
        }
        if (how === 'abort') {
            actor.translation_x = 0;
            actor.translation_y = 0;
            actor.opacity = 255;
        }
        // come fa BoxPointer a fine apertura: riattiva il puntatore
        if (actor._muteInput)
            actor._muteInput.enabled = false;
    }

    // Restituisce apply(v): v = quanto il menù è "presente", 0 nascosto,
    // 1 normale; con le curve con rimbalzo v supera un po' 1.
    _effect(menu, style, p) {
        const actor = menu.actor;
        const side = menu._boxPointer._arrowSide ?? St.Side.TOP;

        // direzione da cui arriva il menù: dal lato della freccia (la barra)
        let dx = 0, dy = 0;
        switch (side) {
        case St.Side.BOTTOM:
            actor.set_pivot_point(0.5, 1);
            dy = 1;
            break;
        case St.Side.LEFT:
            actor.set_pivot_point(0, 0.5);
            dx = -1;
            break;
        case St.Side.RIGHT:
            actor.set_pivot_point(1, 0.5);
            dx = 1;
            break;
        default:
            actor.set_pivot_point(0.5, 0);
            dy = -1;
        }

        const s0 = p.scale / 100;
        const d = p.distance;
        const scaleTo = v => {
            const s = s0 + (1 - s0) * v;
            actor.scale_x = s;
            actor.scale_y = s;
        };
        const slideTo = v => {
            actor.translation_x = dx * d * (1 - v);
            actor.translation_y = dy * d * (1 - v);
        };
        const fadeTo = v => {
            actor.opacity = Math.round(clamp01(v) * 255);
        };

        switch (style) {
        case 'popin':
            return v => {
                scaleTo(v);
                fadeTo(v);
            };
        case 'slide':
            return v => {
                slideTo(v);
                actor.opacity = 255;
            };
        case 'slidefade':
            return v => {
                slideTo(v);
                fadeTo(v);
            };
        case 'fade':
            return v => fadeTo(v);
        case 'classic':
        default:
            return v => {
                scaleTo(v);
                slideTo(v);
                fadeTo(v);
            };
        }
    }
}
