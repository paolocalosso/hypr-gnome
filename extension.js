// Hypr Motion — Hyprland-style open/close window animations for GNOME Shell 51.
//
// How it hooks in: GNOME Shell connects its own 'map' and 'destroy' handlers
// on global.window_manager with .bind(), so they can't be overridden. We block
// those two handlers and connect ours instead. For every window we don't
// animate we call the original method unchanged, so behaviour stays identical.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {WindowManager} from 'resource:///org/gnome/shell/ui/windowManager.js';

import {makeBezier, parseBezier} from './bezier.js';

const FALLBACK_OPEN = '0.05, 0.9, 0.1, 1.05';
const FALLBACK_CLOSE = '0.4, 0, 0.2, 1';
const NORMAL = Meta.WindowType.NORMAL;

const clamp01 = v => Math.min(1, Math.max(0, v));

function resetActor(actor) {
    actor.opacity = 255;
    actor.set_pivot_point(0, 0);
    actor.scale_x = 1;
    actor.scale_y = 1;
    actor.translation_x = 0;
    actor.translation_y = 0;
}

// One running animation, driven by a Clutter.Timeline on the actor's frame
// clock. The easing is applied in JS so any bezier (with overshoot) works.
class Tween {
    constructor(actor, duration, curve, apply, onDone) {
        this._apply = apply;
        this._onDone = onDone;
        this._done = false;

        this._timeline = new Clutter.Timeline({actor, duration});
        this._timeline.connect('new-frame', () => {
            if (!this._done)
                this._apply(curve(this._timeline.get_progress()));
        });
        this._timeline.connect('completed', () => this.stop(true));

        // Safety net: if the actor never gets frames (unmapped, other
        // monitor asleep...) we still finish, so a window can't get stuck.
        this._safetyId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, duration + 1000, () => {
            this._safetyId = 0;
            this.stop(true);
            return GLib.SOURCE_REMOVE;
        });
    }

    start() {
        this._apply(0);
        this._timeline.start();
    }

    stop(callDone) {
        if (this._done)
            return;
        this._done = true;
        if (this._safetyId) {
            GLib.source_remove(this._safetyId);
            this._safetyId = 0;
        }
        this._timeline.stop();
        if (callDone)
            this._onDone();
    }
}

export default class HyprMotionExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._wm = Main.wm;
        this._shellwm = global.window_manager;
        this._tweens = new Map(); // actor -> {tween, kind}
        this._injections = new InjectionManager();

        this._loadCurves();
        this._settings.connectObject('changed', () => this._loadCurves(), this);

        // Original (unbound) methods we delegate to.
        this._origMap = WindowManager.prototype._mapWindow;
        this._origDestroy = WindowManager.prototype._destroyWindow;

        this._hooks = [];
        this._hook('map', (shellwm, actor) => this._onMap(shellwm, actor));
        this._hook('destroy', (shellwm, actor) => this._onDestroy(shellwm, actor));

        // A forced end of effects (window maximized mid-animation, etc.).
        this._killId = this._shellwm.connect('kill-window-effects',
            (shellwm, actor) => this._cancel(actor, true));

        // If GNOME completes a destroy on its own (kill-window-effects calls
        // this), stop our tween first so we never touch a dead actor.
        const ext = this;
        this._injections.overrideMethod(this._wm, '_destroyWindowDone', orig =>
            function (shellwm, actor) {
                ext._cancel(actor, false);
                return orig.call(this, shellwm, actor);
            });
    }

    disable() {
        // Finish every running animation in a consistent state.
        for (const [actor, {tween, kind}] of [...this._tweens]) {
            this._tweens.delete(actor);
            tween.stop(false);
            if (kind === 'open')
                resetActor(actor);
            else
                this._wm._destroyWindowDone(this._shellwm, actor);
        }
        this._tweens = null;

        this._injections.clear();
        this._injections = null;

        this._shellwm.disconnect(this._killId);
        for (const {original, ours} of this._hooks) {
            this._shellwm.disconnect(ours);
            GObject.signal_handler_unblock(this._shellwm, original);
        }
        this._hooks = null;

        this._settings.disconnectObject(this);
        this._settings = null;
        this._wm = null;
        this._shellwm = null;
    }

    _hook(signal, handler) {
        // The first handler for the signal is GNOME Shell's own (connected in
        // the WindowManager constructor at startup, before any extension).
        const original = GObject.signal_handler_find(this._shellwm, {signalId: signal});
        if (!original)
            throw new Error(`hypr-motion: GNOME Shell handler for '${signal}' not found`);
        GObject.signal_handler_block(this._shellwm, original);
        const ours = this._shellwm.connect(signal, handler);
        this._hooks.push({original, ours});
    }

    _loadCurves() {
        const curve = (key, fallback) =>
            makeBezier(parseBezier(this._settings.get_string(key)) ?? parseBezier(fallback));
        this._openCurve = curve('open-bezier', FALLBACK_OPEN);
        this._closeCurve = curve('close-bezier', FALLBACK_CLOSE);
    }

    // Is this window ours to animate with the chosen style? (Pure check:
    // unlike _shouldAnimateActor it doesn't consume the WM "skip" flag.)
    _wantsAnimation(actor, style) {
        if (style === 'default')
            return false;
        if (St.Settings.get().reducedMotion === St.ReducedMotion.REDUCE)
            return false;
        if (this._wm._getAnimationWindowType(actor) !== NORMAL)
            return false;
        return true;
    }

    // ---- open ---------------------------------------------------------

    _onMap(shellwm, actor) {
        const style = this._settings.get_string('open-style');
        if (!this._wantsAnimation(actor, style)) {
            this._callOrig(this._origMap, shellwm, actor);
            return;
        }

        const animate = this._wm._shouldAnimateActor(actor, [NORMAL]);

        // Let GNOME do its bookkeeping (window-type tracking, dimming) and
        // complete the map immediately, without its own animation.
        this._wm._skippedActors.add(actor);
        this._callOrig(this._origMap, shellwm, actor);

        if (!animate)
            return;

        const effect = this._effect(style, actor);
        const tween = new Tween(actor, this._settings.get_int('open-duration'),
            this._openCurve, effect, () => {
                this._tweens.delete(actor);
                resetActor(actor);
            });
        this._tweens.set(actor, {tween, kind: 'open'});

        effect(0); // hidden right away, no flash of the final frame
        if (Main.overview.visible) {
            // Launched from the overview while it is closing: wait for it.
            this._wm._waitForOverviewToHide().then(() => {
                if (this._tweens?.get(actor)?.tween === tween)
                    tween.start();
            });
        } else {
            tween.start();
        }
    }

    // ---- close --------------------------------------------------------

    _onDestroy(shellwm, actor) {
        // A window closed while still opening: drop the open animation.
        this._cancel(actor, true);

        const style = this._settings.get_string('close-style');
        if (!this._wantsAnimation(actor, style)) {
            this._callOrig(this._origDestroy, shellwm, actor);
            return;
        }

        if (!this._wm._shouldAnimateActor(actor, [NORMAL]) || !actor.is_mapped()) {
            // Not animatable (overview open, hidden workspace...): let GNOME
            // destroy it right away, skipping its animation as well.
            this._wm._skippedActors.add(actor);
            this._callOrig(this._origDestroy, shellwm, actor);
            return;
        }

        // Same preamble as WindowManager._destroyWindow for NORMAL windows.
        actor.meta_window.disconnectObject(actor);
        this._wm._destroying.add(actor);

        const effect = this._effect(style, actor);
        const tween = new Tween(actor, this._settings.get_int('close-duration'),
            this._closeCurve, e => effect(1 - e), () => {
                this._tweens.delete(actor);
                this._wm._destroyWindowDone(shellwm, actor);
            });
        this._tweens.set(actor, {tween, kind: 'close'});
        tween.start();
    }

    // ---- shared -------------------------------------------------------

    _callOrig(method, shellwm, actor) {
        try {
            const ret = method.call(this._wm, shellwm, actor);
            ret?.catch?.(e => console.error('hypr-motion:', e));
        } catch (e) {
            console.error('hypr-motion:', e);
        }
    }

    _cancel(actor, reset) {
        const entry = this._tweens?.get(actor);
        if (!entry)
            return;
        this._tweens.delete(actor);
        entry.tween.stop(false);
        if (reset && entry.kind === 'open')
            resetActor(actor);
    }

    // Returns apply(v): v = how "present" the window is. 0 = hidden state,
    // 1 = normal. With overshooting curves v goes a bit past 1 (bounce).
    _effect(style, actor) {
        switch (style) {
        case 'fade':
            return v => {
                actor.opacity = Math.round(clamp01(v) * 255);
            };

        case 'slide':
        case 'slidefade': {
            const [dx, dy] = this._slideOffset(actor);
            const fade = style === 'slidefade';
            const k = fade ? this._settings.get_int('slidefade-percent') / 100 : 1;
            return v => {
                actor.translation_x = dx * k * (1 - v);
                actor.translation_y = dy * k * (1 - v);
                actor.opacity = fade ? Math.round(clamp01(v) * 255) : 255;
            };
        }

        case 'popin':
        default: {
            const s0 = this._settings.get_int('popin-percent') / 100;
            actor.set_pivot_point(0.5, 0.5);
            return v => {
                const s = s0 + (1 - s0) * v;
                actor.scale_x = s;
                actor.scale_y = s;
                actor.opacity = Math.round(clamp01(v) * 255);
            };
        }
        }
    }

    // Offset that puts the window just outside its nearest monitor edge.
    _slideOffset(actor) {
        const win = actor.meta_window;
        const r = win.get_frame_rect();
        const m = global.display.get_monitor_geometry(win.get_monitor());
        const cx = r.x + r.width / 2 - m.x;
        const cy = r.y + r.height / 2 - m.y;

        const options = [
            [cx, [-(r.x + r.width - m.x), 0]],
            [m.width - cx, [m.x + m.width - r.x, 0]],
            [cy, [0, -(r.y + r.height - m.y)]],
            [m.height - cy, [0, m.y + m.height - r.y]],
        ];
        options.sort((a, b) => a[0] - b[0]);
        return options[0][1];
    }
}
