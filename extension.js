// Menu Switch Animation — OPR Torino
//
// GNOME Shell anima un menù della barra (BoxPointer, 150 ms fissi) solo
// quando lo si apre da zero; passando direttamente da un menù all'altro il
// nuovo menù usa la sola dissolvenza. In più lo scorrimento dipende da
// -arrow-rise del tema, che Global Menu azzera quando nasconde la freccia.
//
// Qui ogni menù gestito da Main.panel.menuManager viene aperto senza
// l'animazione di GNOME e animato da noi, sempre allo stesso modo e con i
// parametri delle preferenze. La chiusura resta quella di GNOME.

import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const EASINGS = {
    'ease-out-quad': Clutter.AnimationMode.EASE_OUT_QUAD,
    'ease-out-cubic': Clutter.AnimationMode.EASE_OUT_CUBIC,
    'ease-out-quint': Clutter.AnimationMode.EASE_OUT_QUINT,
    'ease-out-expo': Clutter.AnimationMode.EASE_OUT_EXPO,
    'ease-out-back': Clutter.AnimationMode.EASE_OUT_BACK,
};

export default class MenuSwitchAnimation extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._manager = Main.panel.menuManager;
        this._wrapped = new Map();

        this._manager._menus.forEach(menu => this._wrap(menu));

        // i menù aggiunti dopo (Global Menu li ricrea a ogni cambio di app)
        this._origAddMenu = this._manager.addMenu;
        const self = this;
        this._manager.addMenu = function (menu, ...args) {
            const result = self._origAddMenu.call(this, menu, ...args);
            self._wrap(menu);
            return result;
        };
    }

    disable() {
        if (this._manager) {
            delete this._manager.addMenu;
            if (this._manager.addMenu !== this._origAddMenu)
                this._manager.addMenu = this._origAddMenu;
        }
        for (const [menu, ids] of this._wrapped) {
            delete menu.open;
            try {
                ids.forEach(id => menu.disconnect(id));
            } catch {}
        }
        this._wrapped?.clear();
        this._wrapped = null;
        this._origAddMenu = null;
        this._manager = null;
        this._settings = null;
    }

    _wrap(menu) {
        if (!menu || this._wrapped.has(menu) || typeof menu.open !== 'function')
            return;
        if (!(menu.actor instanceof St.Widget) || !menu._boxPointer)
            return;

        const original = menu.open;
        const self = this;
        menu.open = function (params = {}) {
            const animate = params?.animate !== false;
            const opened = original.call(this, {...params, animate: false});
            if (opened && animate)
                self._animate(this);
            return opened;
        };

        const ids = [menu.connect('destroy', () => this._wrapped?.delete(menu))];
        this._wrapped.set(menu, ids);
    }

    _animate(menu) {
        const actor = menu.actor;
        const s = this._settings;
        const duration = s.get_int('duration');
        const distance = s.get_int('distance');
        const scale = s.get_int('scale') / 100;
        const mode = EASINGS[s.get_string('easing')] ?? Clutter.AnimationMode.EASE_OUT_CUBIC;

        const {reducedMotion} = St.Settings.get();
        const motion = reducedMotion !== St.ReducedMotion.REDUCE;

        actor.remove_all_transitions();
        actor.opacity = 0;

        if (motion) {
            const side = menu._boxPointer._arrowSide ?? St.Side.TOP;
            actor.scale_x = scale;
            actor.scale_y = scale;
            switch (side) {
            case St.Side.BOTTOM:
                actor.set_pivot_point(0.5, 1);
                actor.translation_y = distance;
                break;
            case St.Side.LEFT:
                actor.set_pivot_point(0, 0.5);
                actor.translation_x = -distance;
                break;
            case St.Side.RIGHT:
                actor.set_pivot_point(1, 0.5);
                actor.translation_x = distance;
                break;
            default:
                actor.set_pivot_point(0.5, 0);
                actor.translation_y = -distance;
            }
        }

        actor.ease({
            opacity: 255,
            scale_x: 1,
            scale_y: 1,
            translation_x: 0,
            translation_y: 0,
            duration,
            mode,
            // come fa BoxPointer a fine apertura: riattiva il puntatore
            onStopped: () => {
                if (actor._muteInput)
                    actor._muteInput.enabled = false;
            },
        });
    }
}
