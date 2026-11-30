// Hypr Motion — Hyprland-style window animations for GNOME Shell 51:
// open, close, minimize/unminimize and maximize/resize.
//
// How it hooks in: GNOME Shell connects its own handlers on
// global.window_manager with .bind(), so they can't be overridden. We block
// the handlers we replace and connect ours instead. For every window we don't
// animate we call the original method unchanged, so behaviour stays identical.
// We reuse GNOME's own bookkeeping (_minimizing, _resizing, *Done methods),
// so 'kill-window-effects' keeps working.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {WindowManager} from 'resource:///org/gnome/shell/ui/windowManager.js';

import {makeBezier, parseBezier} from './bezier.js';

const FALLBACK = {
    open: '0.05, 0.9, 0.1, 1.05',
    close: '0.4, 0, 0.2, 1',
    minimize: '0.16, 1, 0.3, 1',
    unminimize: '0.05, 0.9, 0.1, 1.05',
    maximize: '0.05, 0.9, 0.1, 1.05',
};
const NORMAL = Meta.WindowType.NORMAL;

const clamp01 = v => Math.min(1, Math.max(0, v));
const lerp = (a, b, t) => a + (b - a) * t;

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
        // actor -> {tween, kind, reset(), finish()}
        //   reset:  visual cleanup only (GNOME is completing the effect)
        //   finish: cleanup + tell Mutter the effect is complete
        this._tweens = new Map();
        this._injections = new InjectionManager();

        this._loadCurves();
        this._settings.connectObject('changed', () => this._loadCurves(), this);

        // Original (unbound) methods we delegate to.
        const proto = WindowManager.prototype;
        this._orig = {
            map: proto._mapWindow,
            destroy: proto._destroyWindow,
            minimize: proto._minimizeWindow,
            unminimize: proto._unminimizeWindow,
            sizeChanged: proto._sizeChangedWindow,
        };

        this._hooks = [];
        this._hook('map', (wm, a) => this._onMap(wm, a));
        this._hook('destroy', (wm, a) => this._onDestroy(wm, a));
        this._hook('minimize', (wm, a) => this._onMinimize(wm, a));
        this._hook('unminimize', (wm, a) => this._onUnminimize(wm, a));
        this._hook('size-changed', (wm, a) => this._onSizeChanged(wm, a));

        // A forced end of effects. GNOME's own handler (connected earlier)
        // has already completed map/destroy/minimize/resize through the
        // *Done methods below; we finish whatever is left (e.g. unminimize).
        this._killId = this._shellwm.connect('kill-window-effects',
            (shellwm, actor) => this._finish(actor));

        // When GNOME completes an effect on its own, stop our tween first so
        // we never touch a dead actor or fight over its transforms.
        const ext = this;
        for (const name of ['_destroyWindowDone', '_minimizeWindowDone',
            '_unminimizeWindowDone', '_sizeChangeWindowDone']) {
            this._injections.overrideMethod(this._wm, name, orig =>
                function (shellwm, actor) {
                    ext._cancel(actor);
                    return orig.call(this, shellwm, actor);
                });
        }

        // A new size change while our morph is still running (e.g. maximize
        // then immediately unmaximize): complete the running one cleanly
        // before GNOME takes the new snapshot, so we never drive a dead clone.
        this._injections.overrideMethod(this._wm, '_prepareAnimationInfo', orig =>
            function (shellwm, actor, ...args) {
                if (ext._tweens?.get(actor)?.kind === 'maximize')
                    ext._finish(actor);
                return orig.call(this, shellwm, actor, ...args);
            });
    }

    disable() {
        // Finish every running animation in a consistent state.
        for (const actor of [...this._tweens.keys()])
            this._finish(actor);
        this._tweens = null;

        this._injections.clear();
        this._injections = null;

        this._shellwm.disconnect(this._killId);
        for (const {original, ours} of this._hooks) {
            this._shellwm.disconnect(ours);
            GObject.signal_handler_unblock(this._shellwm, original);
        }
        this._hooks = null;
        this._orig = null;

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
        this._curves = {};
        for (const [kind, fallback] of Object.entries(FALLBACK)) {
            this._curves[kind] = makeBezier(
                parseBezier(this._settings.get_string(`${kind}-bezier`)) ??
                parseBezier(fallback));
        }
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

    _run(actor, kind, apply, {reset, finish}) {
        const tween = new Tween(actor, this._settings.get_int(`${kind}-duration`),
            this._curves[kind], apply, () => {
                this._tweens.delete(actor);
                finish();
            });
        this._tweens.set(actor, {tween, kind, reset, finish});
        return tween;
    }

    // ---- open ---------------------------------------------------------

    _onMap(shellwm, actor) {
        const style = this._settings.get_string('open-style');
        if (!this._wantsAnimation(actor, style)) {
            this._callOrig(this._orig.map, shellwm, actor);
            return;
        }

        const animate = this._wm._shouldAnimateActor(actor, [NORMAL]);

        // Let GNOME do its bookkeeping (window-type tracking, dimming) and
        // complete the map immediately, without its own animation.
        this._wm._skippedActors.add(actor);
        this._callOrig(this._orig.map, shellwm, actor);

        if (!animate)
            return;

        const effect = this._effect(style, actor);
        const done = () => resetActor(actor);
        const tween = this._run(actor, 'open', effect, {reset: done, finish: done});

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
        // Closed while opening / minimizing / resizing: end that first.
        this._finish(actor);

        const style = this._settings.get_string('close-style');
        if (!this._wantsAnimation(actor, style)) {
            this._callOrig(this._orig.destroy, shellwm, actor);
            return;
        }

        if (!this._wm._shouldAnimateActor(actor, [NORMAL]) || !actor.is_mapped()) {
            // Not animatable (overview open, hidden workspace...): let GNOME
            // destroy it right away, skipping its animation as well.
            this._wm._skippedActors.add(actor);
            this._callOrig(this._orig.destroy, shellwm, actor);
            return;
        }

        // Same preamble as WindowManager._destroyWindow for NORMAL windows.
        actor.meta_window.disconnectObject(actor);
        this._wm._destroying.add(actor);

        const effect = this._effect(style, actor);
        this._run(actor, 'close', e => effect(1 - e), {
            reset: () => {},
            finish: () => this._wm._destroyWindowDone(shellwm, actor),
        }).start();
    }

    // ---- minimize / unminimize ---------------------------------------

    _onMinimize(shellwm, actor) {
        this._finish(actor); // e.g. still opening or unminimizing

        const style = this._settings.get_string('minimize-style');
        if (!this._wantsAnimation(actor, style)) {
            this._callOrig(this._orig.minimize, shellwm, actor);
            return;
        }
        if (!this._wm._shouldAnimateActor(actor, [NORMAL])) {
            shellwm.completed_minimize(actor);
            return;
        }

        this._wm._minimizing.add(actor);
        const effect = this._effect(style, actor);
        this._run(actor, 'minimize', e => effect(1 - e), {
            reset: () => resetActor(actor),
            finish: () => {
                resetActor(actor);
                this._wm._minimizeWindowDone(shellwm, actor);
            },
        }).start();
    }

    _onUnminimize(shellwm, actor) {
        this._finish(actor); // e.g. restored while still minimizing

        let style = this._settings.get_string('unminimize-style');
        if (style === 'same')
            style = this._settings.get_string('minimize-style');
        if (!this._wantsAnimation(actor, style)) {
            this._callOrig(this._orig.unminimize, shellwm, actor);
            return;
        }
        if (!this._wm._shouldAnimateActor(actor, [NORMAL])) {
            shellwm.completed_unminimize(actor);
            return;
        }

        this._wm._unminimizing.add(actor);
        const effect = this._effect(style, actor);
        effect(0);
        // A minimized actor is hidden: show it now (as GNOME does), or the
        // whole animation runs invisible and the window just pops in at
        // the end.
        actor.show();
        this._run(actor, 'unminimize', effect, {
            reset: () => resetActor(actor),
            finish: () => {
                resetActor(actor);
                this._wm._unminimizeWindowDone(shellwm, actor);
            },
        }).start();
    }

    // ---- maximize / unmaximize / tiling / fullscreen ----------------
    //
    // GNOME's 'size-change' handler (left untouched) freezes the actor and
    // takes a snapshot of the old frame. On 'size-changed' we morph from the
    // old rect to the new one: the snapshot fades out on top while the live
    // window grows underneath, both kept at exactly the same visual size.

    _onSizeChanged(shellwm, actor) {
        const info = actor.__animationInfo;
        const style = this._settings.get_string('maximize-style');
        if (!info || this._wm._resizing.has(actor) ||
            !this._wantsAnimation(actor, style)) {
            this._callOrig(this._orig.sizeChanged, shellwm, actor);
            return;
        }

        const clone = info.clone;
        const src = info.oldRect;
        const dst = actor.meta_window.get_frame_rect();
        if (dst.width <= 0 || dst.height <= 0) {
            this._callOrig(this._orig.sizeChanged, shellwm, actor);
            return;
        }

        this._wm._resizePending.delete(actor);
        this._wm._resizing.add(actor);
        Main.uiGroup.add_child(clone);

        const fadeK = 100 / Math.max(1, this._settings.get_int('maximize-fade-percent'));
        const apply = e => {
            const x = lerp(src.x, dst.x, e);
            const y = lerp(src.y, dst.y, e);
            const w = Math.max(1, lerp(src.width, dst.width, e));
            const h = Math.max(1, lerp(src.height, dst.height, e));

            clone.set_position(x, y);
            clone.scale_x = w / src.width;
            clone.scale_y = h / src.height;
            clone.opacity = Math.round((1 - clamp01(e * fadeK)) * 255);

            actor.translation_x = x - dst.x;
            actor.translation_y = y - dst.y;
            actor.scale_x = w / dst.width;
            actor.scale_y = h / dst.height;
        };

        const tween = this._run(actor, 'maximize', apply, {
            reset: () => {},
            finish: () => this._wm._sizeChangeWindowDone(shellwm, actor),
        });
        tween.start();

        // Unfreeze now, so the scale applies to the new texture size
        // (same as GNOME does right after starting its ease).
        if (actor.__animationInfo) {
            actor.thaw();
            actor.__animationInfo.frozen = false;
        }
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

    // GNOME is completing the effect itself: just stop and clean up visuals.
    _cancel(actor) {
        const entry = this._tweens?.get(actor);
        if (!entry)
            return;
        this._tweens.delete(actor);
        entry.tween.stop(false);
        entry.reset();
    }

    // End our animation now and complete it towards Mutter.
    _finish(actor) {
        const entry = this._tweens?.get(actor);
        if (!entry)
            return;
        this._tweens.delete(actor);
        entry.tween.stop(false);
        entry.finish();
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

        case 'dock': {
            // Shrink towards the window's icon (dash/dock, if it publishes
            // icon geometry) or towards the bottom centre of its monitor.
            // Geometry from Mutter, not from the actor: while minimized the
            // actor's own position/size can be stale.
            const r = actor.meta_window.get_buffer_rect();
            const [tx, ty, s1] = this._dockTarget(actor, r);
            const cx = r.x + r.width / 2;
            const cy = r.y + r.height / 2;
            actor.set_pivot_point(0.5, 0.5);
            return v => {
                const s = Math.max(0.01, lerp(s1, 1, v));
                actor.scale_x = s;
                actor.scale_y = s;
                actor.translation_x = (tx - cx) * (1 - v);
                actor.translation_y = (ty - cy) * (1 - v);
                // stays opaque for most of the trip, fades near the icon
                actor.opacity = Math.round(clamp01(v / 0.6) * 255);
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

    // [centre x, centre y, final scale] for the 'dock' effect.
    _dockTarget(actor, r) {
        const w = Math.max(1, r.width), h = Math.max(1, r.height);
        const [ok, geom] = actor.meta_window.get_icon_geometry();
        if (ok && geom.width > 0 && geom.height > 0) {
            return [geom.x + geom.width / 2, geom.y + geom.height / 2,
                Math.min(geom.width / w, geom.height / h)];
        }
        const m = global.display.get_monitor_geometry(actor.meta_window.get_monitor());
        return [m.x + m.width / 2, m.y + m.height, 0.05];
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
