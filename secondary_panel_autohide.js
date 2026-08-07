// secondary_panel_autohide.js
//
// Autohide for OmniPanel's secondary panels, mirroring Hide Top Bar.
//
// Hide Top Bar only ever manages `Main.layoutManager.panelBox`, i.e. the bar
// on the primary monitor: its PanelVisibilityManager is constructed once with
// `Main.layoutManager.primaryIndex`. The panels OmniPanel creates for the
// other monitors are separate actors it has never heard of, so they stay on
// screen permanently -- the only thing that ever touched their visibility was
// OmniPanel's own active-monitor opacity logic, which is why they looked like
// they "stayed up while the mouse was on that monitor".
//
// This module gives each secondary panel the same behaviour Hide Top Bar
// gives the primary one, driven by Hide Top Bar's own GSettings so the two
// never disagree:
//
//   * slide out of view, and back in when the pointer pushes against the top
//     edge of that monitor (pressure barrier, 'pressure-threshold' /
//     'pressure-timeout', only when 'mouse-sensitive' is set);
//   * per-monitor intellihide ('enable-intellihide', 'enable-active-window');
//   * stay up while the pointer is on the bar or one of its menus is open;
//   * 'show-in-overview', 'animation-time-autohide',
//     'mouse-sensitive-fullscreen-window';
//   * affectsStruts: false, so a hidden bar stops reserving screen space.
//
// Everything is inert unless Hide Top Bar is actually installed and enabled;
// when it is disabled the panels are handed back to the layout manager
// exactly as OmniPanel had set them up.
//
// Not covered: Hide Top Bar's keyboard shortcut. The keybinding belongs to
// that extension and cannot be registered twice, and there is no way to tell
// a shortcut-driven reveal apart from an intellihide one from the outside.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Layout from 'resource:///org/gnome/shell/ui/layout.js';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as PointerWatcher from 'resource:///org/gnome/shell/ui/pointerWatcher.js';

const HIDETOPBAR_UUID = 'hidetopbar@mathieu.bidon.ca';
const HIDETOPBAR_SCHEMA = 'org.gnome.shell.extensions.hidetopbar';

// ExtensionState.ACTIVE. Hard-coded because the enum lives in
// extensionSystem.js, which is not a stable import across shell versions.
const EXT_STATE_ACTIVE = 1;

const [shellMajor] = Config.PACKAGE_VERSION.split('.');
const shellVersion = Number.parseInt(shellMajor);
const ShellActionMode = Shell.ActionMode ?? Shell.KeyBindingMode;

// Triggers that fire while the user is actively using the desktop. They must
// never pull the bar out from under the pointer and must never close an open
// menu. Everything else (overview, settings changes, teardown) is honoured
// unconditionally. Same rule as the patched Hide Top Bar.
const SOFT_HIDE_TRIGGERS = ['mouse-left', 'intellihide'];

const INTELLIHIDE_CHECK_INTERVAL = 100;

// Window types intellihide takes into account, in enum order.
const HANDLED_WINDOW_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DOCK,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
    Meta.WindowType.TOOLBAR,
    Meta.WindowType.MENU,
    Meta.WindowType.UTILITY,
    Meta.WindowType.SPLASHSCREEN,
];

// How long the pointer has to sit on the top row of the monitor to reveal the
// bar, when a pressure barrier cannot be used there (see _updateTrigger).
const EDGE_DWELL_INTERVAL = 50;
const EDGE_DWELL_MS = 250;

let _debug = false;
export function setDebugEnabled(enabled) {
    _debug = !!enabled;
}
function DEBUG(message) {
    if (_debug) console.log('[omnipanel/autohide] ' + message);
}

// ---------------------------------------------------------------------------
// Talking to Hide Top Bar
// ---------------------------------------------------------------------------

// Hide Top Bar's schema is not in our own schema directory, so the default
// source will only know about it if the extension was installed system-wide.
// Fall back to compiling a source from the extension's own schemas directory.
let _settingsCache;
export function getHideTopBarSettings() {
    if (_settingsCache !== undefined) return _settingsCache;
    _settingsCache = null;

    try {
        const source = Gio.SettingsSchemaSource.get_default();
        if (source?.lookup(HIDETOPBAR_SCHEMA, true)) {
            _settingsCache = new Gio.Settings({ schema_id: HIDETOPBAR_SCHEMA });
            return _settingsCache;
        }
    } catch (e) {
        DEBUG('default schema source lookup failed: ' + e);
    }

    const dirs = [];
    const ext = Main.extensionManager?.lookup?.(HIDETOPBAR_UUID);
    const extPath = ext?.path ?? ext?.dir?.get_path?.();
    if (extPath) dirs.push(extPath + '/schemas');
    dirs.push(GLib.get_home_dir() +
        '/.local/share/gnome-shell/extensions/' + HIDETOPBAR_UUID + '/schemas');

    for (const dir of dirs) {
        try {
            if (!GLib.file_test(dir, GLib.FileTest.IS_DIR)) continue;
            const source = Gio.SettingsSchemaSource.new_from_directory(
                dir, Gio.SettingsSchemaSource.get_default(), false);
            const schema = source.lookup(HIDETOPBAR_SCHEMA, true);
            if (!schema) continue;
            _settingsCache = new Gio.Settings({ settings_schema: schema });
            DEBUG('using Hide Top Bar schema from ' + dir);
            return _settingsCache;
        } catch (e) {
            DEBUG('schema source from ' + dir + ' failed: ' + e);
        }
    }

    DEBUG('Hide Top Bar schema not found; autohide stays inert');
    return _settingsCache;
}

// ---------------------------------------------------------------------------
// Finding an open top bar menu
// ---------------------------------------------------------------------------

// Deliberately strict: a false positive keeps the bar on screen forever, and
// freezes OmniPanel's indicator movement along with it.
function isOpenMenu(obj) {
    if (!obj || typeof obj !== 'object') return null;
    if (obj.isOpen !== true) return null;
    if (typeof obj.close !== 'function') return null;
    if (typeof obj.connect !== 'function') return null;
    if (typeof obj.disconnect !== 'function') return null;
    if (obj.actor && obj.actor.visible === false) return null;
    return obj;
}

// Any currently open menu belonging to the top bar, or null.
//
// Three places have to be looked at, and missing any one of them is what makes
// ArcMenu close by itself:
//
//   * Main.panel.menuManager.activeMenu -- the normal case;
//   * Main.panel.statusArea -- the indicator objects live here no matter which
//     panel their actor is currently parented to, which matters precisely
//     because OmniPanel reparents them across monitors;
//   * each button's own PopupMenuManager -- ArcMenu builds its button with
//     PanelMenu.Button(0.5, null, true), so `button.menu` is null and the real
//     popup is registered only with `button.menuManager`, invisible to the
//     panel's own manager.
//
// `panels` are extra panels (OmniPanel's secondary ones) whose boxes should be
// scanned in addition to the primary panel's.
export function findOpenPanelMenu(panels = []) {
    let menu = isOpenMenu(Main.panel.menuManager?.activeMenu);
    if (menu) return menu;

    const buttons = [];
    const push = (b) => { if (b && !buttons.includes(b)) buttons.push(b); };

    const statusArea = Main.panel.statusArea;
    if (statusArea) {
        for (const role in statusArea) {
            try { push(statusArea[role]); } catch (e) { /* ignore */ }
        }
    }

    const boxes = [Main.panel._leftBox, Main.panel._centerBox,
                   Main.panel._rightBox];
    for (const panel of panels) {
        if (!panel) continue;
        boxes.push(panel._leftBox, panel._centerBox, panel._rightBox);
    }
    for (const box of boxes) {
        if (!box) continue;
        let children;
        try { children = box.get_children(); } catch (e) { continue; }
        for (const child of children) push(child._delegate);
    }

    for (const button of buttons) {
        try {
            menu = isOpenMenu(button.menuManager?.activeMenu)
                || isOpenMenu(button.arcMenu)
                || isOpenMenu(button.arcMenuContextMenu)
                || isOpenMenu(button.menu);
        } catch (e) {
            continue;
        }
        if (menu) {
            DEBUG('open menu on ' + (button.constructor?.name ?? '?'));
            return menu;
        }
    }

    return null;
}

export function isHideTopBarEnabled() {
    const ext = Main.extensionManager?.lookup?.(HIDETOPBAR_UUID);
    return !!ext && ext.state === EXT_STATE_ACTIVE;
}

// ---------------------------------------------------------------------------

export class SecondaryPanelAutohide {

    // `box` is the #panelBox wrapper OmniPanel registered as chrome, `panel`
    // the SecondaryPanel inside it. The box stays put at the top of its
    // monitor and the panel is translated out of it, with the box clipping to
    // its own allocation: sliding the box itself would make the bar bleed onto
    // whatever monitor happens to sit above this one.
    constructor(box, panel, monitorIndex) {
        this._box = box;
        this._panel = panel;
        this._monitorIndex = monitorIndex;

        this._settings = getHideTopBarSettings();
        this._pointerWatcher = PointerWatcher.getPointerWatcher();

        this._active = false;
        this._destroyed = false;
        this._animationActive = false;
        this._panelShouldBeVisible = true;
        this._preventHide = false;
        this._intellihideBlock = false;
        this._unredirectDisabled = false;
        this._lastHeight = 0;

        this._pointerListener = null;
        this._edgeListener = null;
        this._edgeDwell = 0;
        this._blockerMenu = null;
        this._menuEvent = null;

        this._panelPressure = null;
        this._panelBarrier = null;
        this._pressureTriggerId = 0;

        this._tracking = false;
        this._trackedWindows = new Map();
        this._overlapTimeoutId = 0;
        this._overlapAgain = false;
        this._overlaps = false;
        this._overlapSeen = false;
        this._initTimeoutId = 0;

        this._signals = [];
        this._settingSignals = [];
        this._extStateSignal = 0;
    }

    enable() {
        if (this._destroyed) return;

        // Watch for Hide Top Bar being enabled or disabled at runtime, even if
        // its schema is missing right now (it may be installed later).
        if (Main.extensionManager && !this._extStateSignal) {
            this._extStateSignal = Main.extensionManager.connect(
                'extension-state-changed', (_m, ext) => {
                    if (ext?.uuid !== HIDETOPBAR_UUID) return;
                    // The schema may only have become resolvable now.
                    if (!this._settings) {
                        _settingsCache = undefined;
                        this._settings = getHideTopBarSettings();
                    }
                    this._sync();
                });
        }

        this._sync();
    }

    destroy() {
        if (this._destroyed) return;
        this._destroyed = true;

        if (this._extStateSignal && Main.extensionManager) {
            Main.extensionManager.disconnect(this._extStateSignal);
            this._extStateSignal = 0;
        }

        this._deactivate();
        this._box = null;
        this._panel = null;
    }

    // -----------------------------------------------------------------------
    // Activation
    // -----------------------------------------------------------------------

    _sync() {
        const want = !!this._settings && isHideTopBarEnabled();
        if (want === this._active) {
            if (want) this._updateTrigger();
            return;
        }
        this._active = want;
        DEBUG('monitor ' + this._monitorIndex + ': autohide ' +
              (want ? 'on' : 'off'));
        if (want) this._activate();
        else this._deactivate();
    }

    _activate() {
        // We own this panel's visibility from here on, exactly like the
        // patched Hide Top Bar does for the primary one. affectsStruts must go
        // so a hidden bar stops reserving space; trackFullscreen must go
        // because the layout manager would otherwise force the box hidden on
        // every restack while a fullscreen window is up, and re-apply it after
        // each of our show() calls. The 'don't reveal over fullscreen'
        // preference is enforced in the trigger handler instead.
        this._setChromeTracking(false);

        // The bar slides by translating the panel inside the box while the box
        // stays put, and the box clips to its own allocation. Moving the box
        // itself -- which is what Hide Top Bar does with the primary panelBox
        // -- would drag the bar onto whatever monitor happens to sit directly
        // above this one, which on a three-head setup is a real possibility.
        this._box.clip_to_allocation = true;

        this._connectSignals();
        this._connectSettings();

        // Give the box a chance to be allocated before the first hide: at this
        // point it has usually never been laid out, so its height still reads
        // 0 and we would compute the resting position from a guess. Hide Top
        // Bar defers its own setup by the same 100ms for the same reason.
        this._initTimeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT, 100, () => {
                this._initTimeoutId = 0;
                if (!this._active || this._destroyed) return GLib.SOURCE_REMOVE;
                this._panelHeight();
                this._updateTrigger();
                this._updateIntellihideStatus();
                return GLib.SOURCE_REMOVE;
            });
    }

    _deactivate() {
        if (this._initTimeoutId) {
            GLib.source_remove(this._initTimeoutId);
            this._initTimeoutId = 0;
        }
        this._disableTrigger();
        this._removePointerWatch();
        this._clearBlockerMenu();
        this._disconnectSettings();
        this._disconnectSignals();
        this._stopWindowTracking();

        this._preventHide = false;
        this._intellihideBlock = false;

        if (this._panel && !this._destroyedActor(this._panel)) {
            this._panel.remove_transition('translation-y');
            this._panel.translation_y = 0;
            this._animationActive = false;
        }
        if (this._box && !this._destroyedActor(this._box)) {
            this._panelShouldBeVisible = true;
            this._box.clip_to_allocation = false;
            this._box.show();
        }
        this._setUnredirectDisabled(false);

        // Hand the box back to the layout manager the way OmniPanel had it.
        if (this._chromeTracking === false) this._setChromeTracking(true);
        this._active = false;
    }

    _destroyedActor(actor) {
        // A GObject-destroyed actor throws on property access; treat it as gone.
        try {
            void actor.visible;
            return false;
        } catch (e) {
            return true;
        }
    }

    _setChromeTracking(trackFullscreenAndStruts) {
        if (this._chromeTracking === trackFullscreenAndStruts) return;
        if (!this._box || this._destroyedActor(this._box)) return;
        this._chromeTracking = trackFullscreenAndStruts;
        Main.layoutManager.removeChrome(this._box);
        Main.layoutManager.addChrome(this._box, {
            affectsStruts: trackFullscreenAndStruts,
            trackFullscreen: trackFullscreenAndStruts,
        });
    }

    // -----------------------------------------------------------------------
    // Geometry
    // -----------------------------------------------------------------------

    _monitor() {
        return Main.layoutManager.monitors?.[this._monitorIndex] ?? null;
    }

    // The bar's height. Both actors report 0 while unallocated (notably right
    // after we hid the box), so the last good value is cached.
    _panelHeight() {
        const h = this._box?.height || this._panel?.height || 0;
        if (h > 0) this._lastHeight = h;
        return this._lastHeight || Main.panel.height || 0;
    }

    // A couple of pixels past the top of the box. The box clips to its own
    // allocation, so overshooting costs nothing, whereas undershooting -- if
    // the height reading is stale because the box has been hidden and is
    // therefore unallocated -- would leave a sliver of the bar on screen.
    _hiddenTranslation() {
        return -(this._panelHeight() + 2);
    }

    _isHidden() {
        if (!this._box || this._destroyedActor(this._box)) return true;
        if (!this._box.visible) return true;
        if (this._animationActive) return false;
        return Math.abs(this._panel.translation_y - this._hiddenTranslation()) < 1;
    }

    // Is the pointer inside the strip the bar occupies when shown?
    _isHovering(x, y) {
        const monitor = this._monitor();
        const height = this._panelHeight();
        if (!monitor || height <= 0 || monitor.width <= 0) return false;
        return x >= monitor.x && x < monitor.x + monitor.width &&
               y >= monitor.y && y < monitor.y + height;
    }

    _monitorInFullscreen() {
        return !!this._monitor()?.inFullscreen;
    }

    // Mutter unredirects a fullscreen window, handing the monitor to it and
    // dropping everything painted above. Holding disable_unredirect() while
    // the bar is up keeps it on screen instead of silently disappearing. The
    // call is refcounted, so it is fine that Hide Top Bar holds one too.
    _setUnredirectDisabled(disabled) {
        if (this._unredirectDisabled === disabled) return;
        try {
            const compositor = global.compositor;
            if (disabled) {
                if (compositor?.disable_unredirect) compositor.disable_unredirect();
                else if (Meta.disable_unredirect_for_display)
                    Meta.disable_unredirect_for_display(global.display);
                else return;
            } else {
                if (compositor?.enable_unredirect) compositor.enable_unredirect();
                else if (Meta.enable_unredirect_for_display)
                    Meta.enable_unredirect_for_display(global.display);
                else return;
            }
        } catch (e) {
            DEBUG('unredirect control unavailable: ' + e);
            return;
        }
        this._unredirectDisabled = disabled;
    }

    // -----------------------------------------------------------------------
    // Show / hide
    // -----------------------------------------------------------------------

    show(animationTime, trigger) {
        if (!this._active || this._destroyed) return;
        if (!this._box || this._destroyedActor(this._box)) return;

        DEBUG('monitor ' + this._monitorIndex + ': show(' + trigger + ')');

        if (this._animationActive) {
            this._panel.remove_transition('translation-y');
            this._animationActive = false;
        }

        this._panelShouldBeVisible = true;
        this._setUnredirectDisabled(true);
        this._box.show();

        if (!(animationTime > 0)) {
            this._panel.translation_y = 0;
            this._afterShow();
            return;
        }

        this._animationActive = true;
        this._panel.ease({
            translation_y: 0,
            duration: animationTime * 1000,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this._animationActive = false;
                this._afterShow();
            },
        });
    }

    _afterShow() {
        if (!this._active || this._destroyed) return;
        if (this._isHovering(...global.get_pointer())) {
            // Pointer is on the bar: watch it so we hide the moment it leaves.
            this._addPointerWatch();
        } else {
            this._handleMenus();
        }
    }

    hide(animationTime, trigger) {
        if (!this._active || this._destroyed) return;
        if (!this._box || this._destroyedActor(this._box)) return;
        if (this._preventHide && trigger !== 'destroy') return;

        const hidden = this._isHidden();

        // Already tucked away: nothing to animate, and nothing to protect.
        if (hidden && !this._animationActive) {
            this._removePointerWatch();
            this._panelShouldBeVisible = false;
            return;
        }

        if (!hidden && SOFT_HIDE_TRIGGERS.includes(trigger)) {
            // Never yank the bar out from under the pointer. Showing it makes
            // intellihide recompute the overlap, and the resulting change
            // would otherwise hide it again a fraction of a second later with
            // the pointer standing still.
            if (this._isHovering(...global.get_pointer())) {
                DEBUG('monitor ' + this._monitorIndex + ': hide(' + trigger +
                      ') blocked, pointer on bar');
                this._addPointerWatch();
                return;
            }
            // Never close a menu from under the user: moving the pointer off
            // the bar and into its own menu must not count as leaving.
            const menu = this._getOpenPanelMenu();
            if (menu) {
                this._waitForMenu(menu);
                return;
            }
        }

        DEBUG('monitor ' + this._monitorIndex + ': hide(' + trigger + ')');

        this._removePointerWatch();
        this._panelShouldBeVisible = false;

        if (this._animationActive) {
            this._panel.remove_transition('translation-y');
            this._animationActive = false;
        }

        const target = this._hiddenTranslation();

        if (!(animationTime > 0)) {
            this._panel.translation_y = target;
            this._box.hide();
            this._setUnredirectDisabled(false);
            return;
        }

        this._animationActive = true;
        this._panel.ease({
            translation_y: target,
            duration: animationTime * 1000,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this._animationActive = false;
                if (this._panelShouldBeVisible) return;
                // Hide the box as well: clipping already keeps the translated
                // bar off neighbouring monitors, but a hidden box also drops
                // out of picking and stops any themed #panelBox background.
                this._box.hide();
                this._setUnredirectDisabled(false);
            },
        });
    }

    _animTime() {
        return this._settings.get_double('animation-time-autohide');
    }

    // -----------------------------------------------------------------------
    // Pointer
    // -----------------------------------------------------------------------

    _addPointerWatch() {
        if (this._pointerListener) return;
        this._pointerListener = this._pointerWatcher.addWatch(
            10, this._handlePointer.bind(this));
    }

    _removePointerWatch() {
        if (!this._pointerListener) return;
        if (typeof this._pointerListener.remove === 'function')
            this._pointerListener.remove();
        else
            this._pointerWatcher._removeWatch(this._pointerListener);
        this._pointerListener = null;
    }

    _handlePointer(x, y) {
        if (this._animationActive) return;
        if (this._isHovering(x, y)) return;
        // Stop polling here; hide() re-arms the watch itself if it decides the
        // bar has to stay up for now.
        this._removePointerWatch();
        this._handleMenus();
    }

    _handleMenus() {
        if (Main.overview.visible) return;
        this.hide(this._animTime(), 'mouse-left');
    }

    // -----------------------------------------------------------------------
    // Menus
    // -----------------------------------------------------------------------

    _getOpenPanelMenu() {
        if (!this._panel || this._destroyedActor(this._panel)) return null;
        return findOpenPanelMenu([this._panel]);
    }

    _clearBlockerMenu() {
        if (this._blockerMenu && this._menuEvent) {
            try { this._blockerMenu.disconnect(this._menuEvent); }
            catch (e) { /* menu already destroyed */ }
        }
        this._blockerMenu = null;
        this._menuEvent = null;
    }

    _waitForMenu(menu) {
        if (this._blockerMenu === menu) return;
        this._clearBlockerMenu();
        this._blockerMenu = menu;
        this._menuEvent = menu.connect('open-state-changed', (_m, open) => {
            if (open) return;
            this._clearBlockerMenu();
            this._handleMenus();
        });
    }

    // -----------------------------------------------------------------------
    // Reveal trigger: pressure barrier, or edge dwell where a barrier would
    // get in the way
    // -----------------------------------------------------------------------

    _updateTrigger() {
        this._disableTrigger();
        if (!this._settings.get_boolean('mouse-sensitive')) return;

        if (this._topEdgeIsFree()) this._initPressureBarrier();
        else this._initEdgeDwellWatch();
    }

    _disableTrigger() {
        if (this._panelBarrier && this._panelPressure) {
            this._panelPressure.removeBarrier(this._panelBarrier);
            this._panelBarrier.destroy();
        }
        this._panelBarrier = null;
        if (this._panelPressure) {
            // PressureBarrier is a plain EventEmitter, so an undisconnected
            // handler keeps this object -- and through it the whole controller
            // -- alive for as long as anything still references the emitter.
            if (this._pressureTriggerId) {
                try { this._panelPressure.disconnect(this._pressureTriggerId); }
                catch (e) { /* already gone */ }
            }
            this._panelPressure.destroy?.();
            this._panelPressure = null;
        }
        this._pressureTriggerId = 0;
        this._removeEdgeDwellWatch();
    }

    // A pressure barrier makes the pointer stick until the threshold is
    // overrun. Along a real screen edge that is exactly what we want; along a
    // seam with another monitor stacked directly above it would fight the user
    // every single time they cross between the two, so we fall back to a dwell
    // check there.
    _topEdgeIsFree() {
        const monitor = this._monitor();
        if (!monitor) return false;
        for (const [i, other] of (Main.layoutManager.monitors ?? []).entries()) {
            if (i === this._monitorIndex) continue;
            const touchesFromAbove = other.y + other.height > monitor.y - 1 &&
                                     other.y < monitor.y;
            const overlapsHorizontally = other.x < monitor.x + monitor.width &&
                                         other.x + other.width > monitor.x;
            if (touchesFromAbove && overlapsHorizontally) {
                DEBUG('monitor ' + this._monitorIndex + ': top edge shared with ' +
                      'monitor ' + i + ', using dwell instead of a barrier');
                return false;
            }
        }
        return true;
    }

    _onTriggered() {
        if (this._monitorInFullscreen() &&
            !this._settings.get_boolean('mouse-sensitive-fullscreen-window')) {
            DEBUG('monitor ' + this._monitorIndex +
                  ': reveal ignored, monitor is in fullscreen');
            return;
        }
        this.show(this._animTime(), 'mouse-enter');
    }

    _initPressureBarrier() {
        const monitor = this._monitor();
        if (!monitor || monitor.width <= 0) return;

        this._panelPressure = new Layout.PressureBarrier(
            this._settings.get_int('pressure-threshold'),
            this._settings.get_int('pressure-timeout'),
            ShellActionMode.NORMAL);
        this._pressureTriggerId =
            this._panelPressure.connect('trigger', () => this._onTriggered());

        this._panelBarrier = new Meta.Barrier({
            ...(shellVersion === 45
                ? { display: global.display }
                : { backend: global.backend }),
            x1: monitor.x,
            x2: monitor.x + monitor.width,
            y1: monitor.y,
            y2: monitor.y,
            directions: Meta.BarrierDirection.POSITIVE_Y,
        });
        this._panelPressure.addBarrier(this._panelBarrier);
    }

    _initEdgeDwellWatch() {
        if (this._edgeListener) return;
        this._edgeDwell = 0;
        this._edgeListener = this._pointerWatcher.addWatch(
            EDGE_DWELL_INTERVAL, (x, y) => {
                const monitor = this._monitor();
                if (!monitor) return;
                const onTopRow = y >= monitor.y && y < monitor.y + 1 &&
                                 x >= monitor.x && x < monitor.x + monitor.width;
                if (!onTopRow) {
                    this._edgeDwell = 0;
                    return;
                }
                // Merely crossing from the monitor above passes through this
                // row without lingering, so only a real dwell reveals the bar.
                this._edgeDwell += EDGE_DWELL_INTERVAL;
                if (this._edgeDwell < EDGE_DWELL_MS) return;
                this._edgeDwell = 0;
                if (!this._isHidden()) return;
                this._onTriggered();
            });
    }

    _removeEdgeDwellWatch() {
        if (!this._edgeListener) return;
        if (typeof this._edgeListener.remove === 'function')
            this._edgeListener.remove();
        else
            this._pointerWatcher._removeWatch(this._edgeListener);
        this._edgeListener = null;
        this._edgeDwell = 0;
    }

    // -----------------------------------------------------------------------
    // Intellihide (per monitor)
    // -----------------------------------------------------------------------

    _updateIntellihideStatus() {
        if (this._settings.get_boolean('enable-intellihide')) {
            this._intellihideBlock = false;
            this._preventHide = false;
            this._startWindowTracking();
            this._checkOverlap();
        } else {
            this._stopWindowTracking();
            this._intellihideBlock = true;
            this._preventHide = false;
            this.hide(0, 'init');
        }
    }

    _startWindowTracking() {
        if (this._tracking) return;
        this._tracking = true;
        for (const wa of global.get_window_actors()) this._addWindowSignals(wa);
    }

    _stopWindowTracking() {
        this._tracking = false;
        for (const [wa, ids] of this._trackedWindows) {
            for (const id of ids) {
                try { wa.disconnect(id); } catch (e) { /* actor gone */ }
            }
        }
        this._trackedWindows.clear();
        if (this._overlapTimeoutId) {
            GLib.source_remove(this._overlapTimeoutId);
            this._overlapTimeoutId = 0;
        }
        this._overlapAgain = false;
    }

    _addWindowSignals(wa) {
        if (!this._tracking) return;
        if (this._trackedWindows.has(wa)) return;
        if (!this._handledWindow(wa)) return;
        const ids = [
            wa.connect('notify::allocation', () => this._checkOverlap()),
            wa.connect('destroy', () => {
                this._trackedWindows.delete(wa);
                this._checkOverlap();
            }),
        ];
        this._trackedWindows.set(wa, ids);
    }

    // Throttled to one real check per INTELLIHIDE_CHECK_INTERVAL, as upstream.
    _checkOverlap() {
        if (!this._active || this._intellihideBlock) return;
        if (this._overlapTimeoutId) {
            this._overlapAgain = true;
            return;
        }
        this._doCheckOverlap();
        this._overlapTimeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT, INTELLIHIDE_CHECK_INTERVAL, () => {
                this._doCheckOverlap();
                if (this._overlapAgain) {
                    this._overlapAgain = false;
                    return GLib.SOURCE_CONTINUE;
                }
                this._overlapTimeoutId = 0;
                return GLib.SOURCE_REMOVE;
            });
    }

    _doCheckOverlap() {
        if (!this._active || this._intellihideBlock) return;

        const monitor = this._monitor();
        const height = this._panelHeight();
        if (!monitor || height <= 0) return;

        const target = {
            x1: monitor.x, x2: monitor.x + monitor.width,
            y1: monitor.y, y2: monitor.y + height,
        };

        const tracker = Shell.WindowTracker.get_default();
        const focusWindow = global.display.get_focus_window();
        const focusApp = tracker.focus_app;
        const onlyActive = this._settings.get_boolean('enable-active-window');
        const currentWorkspace =
            global.workspace_manager.get_active_workspace_index();

        // Topmost window on this monitor: its app counts even when the focus
        // is on another screen, which is the normal multi-head case.
        let topApp = null;
        const actors = global.get_window_actors();
        for (let i = actors.length - 1; i >= 0; i--) {
            const win = actors[i].get_meta_window?.();
            if (!win) continue;
            if (!this._handledWindow(actors[i])) continue;
            if (win.get_monitor() !== this._monitorIndex) continue;
            topApp = tracker.get_window_app(win);
            break;
        }

        let overlaps = false;
        for (const wa of actors) {
            const win = wa.get_meta_window?.();
            if (!win) continue;
            if (!this._handledWindow(wa)) continue;
            if (win.get_monitor() !== this._monitorIndex) continue;
            if (win.get_workspace()?.index() !== currentWorkspace) continue;
            if (!win.showing_on_its_workspace()) continue;

            if (onlyActive && focusApp) {
                const app = tracker.get_window_app(win);
                const sideBySide =
                    focusWindow &&
                    focusWindow.maximized_vertically &&
                    !focusWindow.maximized_horizontally &&
                    win.maximized_vertically &&
                    !win.maximized_horizontally &&
                    win.get_monitor() === focusWindow.get_monitor();
                if (app !== focusApp && app !== topApp && !sideBySide &&
                    !win.is_above())
                    continue;
            }

            const rect = win.get_frame_rect();
            if (rect.x < target.x2 && rect.x + rect.width > target.x1 &&
                rect.y < target.y2 && rect.y + rect.height > target.y1) {
                overlaps = true;
                break;
            }
        }

        if (overlaps === this._overlaps && this._overlapSeen) return;
        this._overlaps = overlaps;
        this._overlapSeen = true;
        this._updatePreventHide();
    }

    _updatePreventHide() {
        if (this._intellihideBlock) return;
        this._preventHide = !this._overlaps;
        DEBUG('monitor ' + this._monitorIndex +
              ': preventHide=' + this._preventHide);
        const animTime = this._animTime();
        if (this._preventHide) {
            if (this._showInOverview() || !Main.overview.visible)
                this.show(animTime, 'intellihide');
        } else if (!Main.overview.visible) {
            this.hide(animTime, 'intellihide');
        }
    }

    _handledWindow(wa) {
        const win = wa.get_meta_window?.();
        if (!win) return false;

        // Desktop-icon windows cover the whole screen and would pin the bar
        // down forever.
        const ignoreApps = ['com.rastersoft.ding', 'com.desktop.ding'];
        if (ignoreApps.includes(win.get_gtk_application_id()) &&
            win.is_skip_taskbar())
            return false;

        if (win.get_wm_class() === 'DropDownTerminalWindow') return true;

        return HANDLED_WINDOW_TYPES.includes(win.get_window_type());
    }

    // -----------------------------------------------------------------------
    // Signals
    // -----------------------------------------------------------------------

    _showInOverview() {
        return this._settings.get_boolean('show-in-overview');
    }

    _connect(object, signal, handler) {
        const id = object.connect(signal, handler);
        this._signals.push([object, id]);
    }

    _connectSignals() {
        this._connect(Main.overview, 'showing', () => {
            if (this._showInOverview()) this.show(
                this._settings.get_double('animation-time-overview'),
                'showing-overview');
            else this.hide(
                this._settings.get_double('animation-time-overview'),
                'hiding-overview');
        });
        this._connect(Main.overview, 'hiding', () => {
            if (this._preventHide) this.show(
                this._settings.get_double('animation-time-overview'),
                'hiding-overview');
            else this.hide(
                this._settings.get_double('animation-time-overview'),
                'hiding-overview');
        });

        this._connect(global.display, 'restacked', () => this._checkOverlap());
        this._connect(global.display, 'window-created', (_d, win) => {
            const wa = win.get_compositor_private();
            if (wa) this._addWindowSignals(wa);
            this._checkOverlap();
        });
        this._connect(Shell.WindowTracker.get_default(), 'notify::focus-app',
            () => this._checkOverlap());
        this._connect(global.window_manager, 'switch-workspace',
            () => this._checkOverlap());

        this._connect(global.display, 'in-fullscreen-changed', () => {
            // We took trackFullscreen away from the layout manager, so the
            // "don't show over fullscreen windows" preference is ours to obey.
            if (this._monitorInFullscreen() &&
                !this._settings.get_boolean('mouse-sensitive-fullscreen-window'))
                this.hide(0, 'fullscreen');
        });

        this._connect(this._box, 'notify::height', () => {
            this._panelHeight();
            // Re-apply the resting position: a bar that grew or shrank while
            // hidden would otherwise be translated by the wrong amount.
            if (!this._animationActive && !this._panelShouldBeVisible)
                this._panel.translation_y = this._hiddenTranslation();
            this._checkOverlap();
        });

        this._connect(this._box, 'notify::visible', () => {
            // Safety net: if anything else hides the box while we mean it to be
            // up, put it back.
            if (!this._panelShouldBeVisible) return;
            if (this._box.visible) return;
            if (Main.sessionMode.isLocked) return;
            DEBUG('monitor ' + this._monitorIndex +
                  ': box was hidden externally, restoring it');
            this._box.show();
        });
    }

    _disconnectSignals() {
        for (const [object, id] of this._signals) {
            try { object.disconnect(id); } catch (e) { /* object gone */ }
        }
        this._signals = [];
    }

    _connectSettings() {
        const watch = (key, handler) => {
            const id = this._settings.connect('changed::' + key, handler);
            this._settingSignals.push(id);
        };
        watch('mouse-sensitive', () => this._updateTrigger());
        watch('pressure-threshold', () => this._updateTrigger());
        watch('pressure-timeout', () => this._updateTrigger());
        watch('enable-intellihide', () => this._updateIntellihideStatus());
        watch('enable-active-window', () => {
            this._overlapSeen = false;
            this._checkOverlap();
        });
        watch('mouse-sensitive-fullscreen-window', () => {
            if (this._monitorInFullscreen() &&
                !this._settings.get_boolean('mouse-sensitive-fullscreen-window'))
                this.hide(0, 'fullscreen');
        });
    }

    _disconnectSettings() {
        for (const id of this._settingSignals) {
            try { this._settings.disconnect(id); } catch (e) { /* ignore */ }
        }
        this._settingSignals = [];
    }
}
