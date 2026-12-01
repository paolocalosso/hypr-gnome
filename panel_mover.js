import GObject from 'gi://GObject';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { SecondaryPanelAutohide, findOpenPanelMenu,
         setDebugEnabled as setAutohideDebug }
    from './secondary_panel_autohide.js';
import { boxOrientation } from './st_compat.js';

const SecondaryPanel = GObject.registerClass(
    class SecondaryPanel extends St.Widget {
        _init(monitorIndex, panelMoverInstance) {
            super._init({
                name: 'panel',
                reactive: true,
                style_class: 'panel', 
            });

            this._monitorIndex = monitorIndex;
            this._ext = panelMoverInstance;

            // No fixed height: let the theme CSS (#panel / #panel.openbar)
            // determine it, exactly like the real panel.

            this.layout_manager = new Clutter.BinLayout();

            // Use the same box names as the real panel (#panelLeft etc.) so that
            // theming extensions (e.g. OpenBar) style them via their CSS selectors.
            this._leftBox = new St.BoxLayout({
                name: 'panelLeft',
                x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.FILL
            });
            this._centerBox = new St.BoxLayout({
                name: 'panelCenter',
                x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.FILL
            });
            this._rightBox = new St.BoxLayout({
                name: 'panelRight',
                x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.FILL
            });

            this.add_child(this._leftBox);
            this.add_child(this._centerBox);
            this.add_child(this._rightBox);

            // Mirror style classes and pseudo classes from the primary panel
            // so styling extensions like OpenBar ('.openbar', '.candybar',
            // ':windowmax', ...) apply here too.
            this._mainPanelSignals = [
                Main.panel.connect('notify::style-class', () => this._syncStyleFromMainPanel()),
                Main.panel.connect('notify::pseudo-class', () => this._syncStyleFromMainPanel()),
            ];
            this._syncStyleFromMainPanel();
        }

        _syncStyleFromMainPanel() {
            let mainClasses = (Main.panel.get_style_class_name() || '').split(/\s+/).filter(c => c);
            if (!mainClasses.includes('panel'))
                mainClasses.push('panel');
            // Keep the opaque fallback look only when no theming extension is active
            if (!mainClasses.includes('openbar') && !mainClasses.includes('solid'))
                mainClasses.push('solid');
            this.set_style_class_name(mainClasses.join(' '));
            this.set_style_pseudo_class(Main.panel.get_style_pseudo_class());

            // Mirror the panelBox classes onto our container box as well
            if (this._box) {
                this._box.set_style_class_name(
                    Main.layoutManager.panelBox.get_style_class_name() || '');
            }
        }

        destroy() {
            if (this._mainPanelSignals) {
                for (let id of this._mainPanelSignals)
                    Main.panel.disconnect(id);
                this._mainPanelSignals = null;
            }
            super.destroy();
        }
    }
);

export default class PanelMover {
    constructor(settings) {
        this._settings = settings;
        this._enabled = false;
        this._panels = [];
        // One autohide controller per secondary panel. Inert unless Hide Top
        // Bar is installed and enabled; see secondary_panel_autohide.js.
        this._autohiders = [];
        this._monitorsChangedId = 0;
        this._movementLoopId = 0;
        this._activeMonitor = -1;
        this._lastTargetPanel = null;
        this._settingsChangedId = 0;
        this._edgeFixIds = [];
    }

    enable() {
        if (this._enabled) return;
        this._enabled = true;

        try {
            setAutohideDebug(this._settings.get_boolean('enable-debug-logs'));
        } catch (e) { /* key may be missing on an older schema */ }

        this._createPanels();
        this._monitorsChangedId = Main.layoutManager.connect('monitors-changed', this._createPanels.bind(this));
        
        this._settingsChangedId = this._settings.connect('changed', this._onSettingsChanged.bind(this));

        this._lilypadPatched = false;
        this._lilypadProto = null;
        this._lilypadPatched = this._patchLilypadCompat();

        this._startMovementEngine();
    }

    disable() {
        if (!this._enabled) return;
        this._enabled = false;

        if (this._monitorsChangedId) {
            Main.layoutManager.disconnect(this._monitorsChangedId);
            this._monitorsChangedId = 0;
        }
        if (this._settingsChangedId) {
            this._settings.disconnect(this._settingsChangedId);
            this._settingsChangedId = 0;
        }

        this._unpatchLilypadCompat();

        this._stopMovementEngine();
        this._returnExtensionsToPrimary();
        this._removePlaceholders(Main.panel);
        this._destroyPanels();
        this._cancelEdgeFix();
        // the indicators are back in the primary panel: one last pass, now
        this._fixEdgePseudoClasses();
    }

    // ---------------------------------------------------------------------
    // :first-child / :last-child of moved indicators.
    //
    // St assigns these two pseudo classes in a deferred update, and each box
    // remembers which child it gave them to. When an indicator moves from one
    // panel's box to another's, the destination marks it first/last, and then
    // the source box's own update removes the class from its remembered
    // "previous last child" -- which is that same indicator, now living in the
    // other box. Depending on which update runs first, a moved indicator
    // loses :first-child or :last-child, and themes that round the ends of a
    // group with them (Open Bar's Trilands) draw it wrong. After every move,
    // once St's updates have run, we set both classes again from what is
    // actually visible in each box.

    _scheduleEdgeFix() {
        this._cancelEdgeFix();
        // two passes: one right after St's idle updates, one later for
        // indicators whose visibility settles after the move (Lilypad, Isle)
        for (const delay of [60, 400]) {
            const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, delay, () => {
                this._edgeFixIds = this._edgeFixIds.filter(x => x !== id);
                this._fixEdgePseudoClasses();
                return GLib.SOURCE_REMOVE;
            });
            this._edgeFixIds.push(id);
        }
    }

    _cancelEdgeFix() {
        for (const id of this._edgeFixIds ?? [])
            GLib.source_remove(id);
        this._edgeFixIds = [];
    }

    _fixEdgePseudoClasses() {
        const panels = [Main.panel, ...this._panels];
        for (const panel of panels) {
            for (const name of ['_leftBox', '_centerBox', '_rightBox']) {
                const box = panel[name];
                if (!box)
                    continue;
                const kids = box.get_children().filter(c => c instanceof St.Widget);
                const visible = kids.filter(c => c.visible);
                const first = visible[0] ?? null;
                const last = visible[visible.length - 1] ?? null;
                for (const c of kids) {
                    if (c === first)
                        c.add_style_pseudo_class('first-child');
                    else
                        c.remove_style_pseudo_class('first-child');
                    if (c === last)
                        c.add_style_pseudo_class('last-child');
                    else
                        c.remove_style_pseudo_class('last-child');
                }
            }
        }
    }

    // ---------------------------------------------------------------------
    // Lilypad compatibility shim.
    //
    // Lilypad (lilypad@shendrew.github.io) reads/writes Main.panel._rightBox
    // directly to enumerate and group the tray indicators. When the active
    // monitor is a secondary one, OmniPanel has moved those indicators into
    // the secondary panel's right box, so Main.panel._rightBox is empty and
    // Lilypad's toggle finds nothing (works only on the primary monitor).
    //
    // We wrap Lilypad's ContainerService.getOrder()/arrange() so that, for
    // the duration of those synchronous calls only, Main.panel._rightBox
    // transparently points at the box that currently hosts Lilypad's own
    // indicator (i.e. the active monitor's right box). Lilypad itself is left
    // untouched, so it survives reinstalls/updates.
    // ---------------------------------------------------------------------
    _getActiveRightBox() {
        const ind = Main.panel.statusArea?.['lilypad@shendrew.github.io'];
        const box = ind?.container?.get_parent();
        return box || Main.panel._rightBox;
    }

    _patchLilypadCompat() {
        const ext = Main.extensionManager?.lookup?.('lilypad@shendrew.github.io');
        const cs = ext?.stateObj?._containerService;
        if (!cs) return false;

        const proto = Object.getPrototypeOf(cs);
        if (!proto || proto._omniLilypadPatched) {
            this._lilypadProto = proto || null;
            return !!proto;
        }

        const self = this;
        const wrap = (name) => {
            const orig = proto[name];
            if (typeof orig !== 'function') return;
            proto['_omniOrig_' + name] = orig;
            proto[name] = function (...args) {
                const activeBox = self._getActiveRightBox();
                const saved = Main.panel._rightBox;
                const needRestore = activeBox && activeBox !== saved;
                if (needRestore) Main.panel._rightBox = activeBox;
                try {
                    return orig.apply(this, args);
                } finally {
                    if (needRestore) Main.panel._rightBox = saved;
                }
            };
        };

        wrap('getOrder');
        wrap('arrange');
        proto._omniLilypadPatched = true;
        this._lilypadProto = proto;
        return true;
    }

    _unpatchLilypadCompat() {
        const proto = this._lilypadProto;
        if (!proto || !proto._omniLilypadPatched) return;
        for (const name of ['getOrder', 'arrange']) {
            const key = '_omniOrig_' + name;
            if (proto[key]) {
                proto[name] = proto[key];
                delete proto[key];
            }
        }
        delete proto._omniLilypadPatched;
        this._lilypadProto = null;
    }

    _onSettingsChanged(settings, key) {
        const movementKeys = ['movement-speed', 'highlight-active', 'active-panel-color', 'translucent-inactive', 'inactive-opacity', 'hide-inactive-panels', 'animation-style', 'show-clock'];

        if (key === 'enable-debug-logs') {
            setAutohideDebug(this._settings.get_boolean('enable-debug-logs'));
            return;
        }

        if (key === 'movement-speed') {
            this._startMovementEngine();
        } else if (movementKeys.includes(key)) {
            this._lastTargetPanel = null; 
            this._moveBoxes(this._activeMonitor);
        }
    }

    _startMovementEngine() {
        this._stopMovementEngine();
        let speed = this._settings.get_int('movement-speed');
        
        this._movementLoopId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, speed, () => {
            this._runMovementLogic();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopMovementEngine() {
        if (this._movementLoopId) {
            GLib.source_remove(this._movementLoopId);
            this._movementLoopId = 0;
        }
    }

    _createPanels() {
        this._returnExtensionsToPrimary();
        this._destroyPanels();

        let monitors = Main.layoutManager.monitors;
        let primaryIndex = Main.layoutManager.primaryIndex;

        this._injectPlaceholders(Main.panel, true);

        for (let i = 0; i < monitors.length; i++) {
            if (i === primaryIndex) continue;

            let panel = new SecondaryPanel(i, this);
            this._injectPlaceholders(panel, false);

            // Wrap the panel in a container box (like the real #panelBox) so
            // that CSS margins on #panel (e.g. OpenBar floating bar) are
            // absorbed by the box instead of shifting the panel sideways.
            let box = new St.BoxLayout({ name: 'panelBox', ...boxOrientation(true) });
            box.add_child(panel);
            panel._box = box;
            panel._syncStyleFromMainPanel();

            Main.layoutManager.addChrome(box, { affectsStruts: true, trackFullscreen: true });
            let monitor = Main.layoutManager.monitors[i];
            box.set_position(monitor.x, monitor.y);
            box.set_size(monitor.width, -1);

            this._panels.push(panel);

            // Hide Top Bar only manages Main.layoutManager.panelBox, i.e. the
            // bar on the primary monitor, so without this the secondary bars
            // never autohide. The controller re-registers the chrome with
            // affectsStruts/trackFullscreen off while it is in charge, and
            // puts it back exactly as set above when it stands down.
            let autohider = new SecondaryPanelAutohide(box, panel, i);
            panel._autohider = autohider;
            this._autohiders.push(autohider);
            autohider.enable();
        }

        this._activeMonitor = -1;
        this._lastTargetPanel = null;
    }

    _destroyPanels() {
        // Before the actors go: the controller restores the panel's transform
        // and hands the chrome registration back to the layout manager.
        for (let autohider of this._autohiders) autohider.destroy();
        this._autohiders = [];

        for (let panel of this._panels) {
            delete panel._autohider;
            this._removePlaceholders(panel);
            let box = panel._box;
            if (box) {
                Main.layoutManager.removeChrome(box);
                box.destroy(); // destroys the panel inside as well
            } else {
                Main.layoutManager.removeChrome(panel);
                panel.destroy();
            }
        }
        this._panels = [];
    }

    _injectPlaceholders(panel, isPrimary) {
        if (!panel._omniClock) {
            let clock = new St.Label({ style_class: 'clock-display', y_align: Clutter.ActorAlign.CENTER });
            let wallClock = new GnomeDesktop.WallClock();
            let binding = wallClock.bind_property('clock', clock, 'text', GObject.BindingFlags.SYNC_CREATE);
            
            clock._wallClock = wallClock; 
            clock._wallClockBinding = binding;
            clock._isOmniPlaceholder = true;
            clock._isPrimaryPlaceholder = isPrimary;
            
            panel._centerBox.insert_child_at_index(clock, 0);
            panel._omniClock = clock;

            if (isPrimary) clock.hide();
        }
    }

    _removePlaceholders(panel) {
        if (panel._omniClock) {
            panel._centerBox.remove_child(panel._omniClock);
            if (panel._omniClock._wallClockBinding) {
                panel._omniClock._wallClockBinding.unbind();
            }
            panel._omniClock.destroy();
            delete panel._omniClock;
        }
    }

    _runMovementLogic() {
        if (Main.sessionMode.isLocked) return;

        // Lilypad may be enabled after OmniPanel; keep trying until patched.
        if (!this._lilypadPatched)
            this._lilypadPatched = this._patchLilypadCompat();

        let monitorIndex = global.display.get_current_monitor();

        if (monitorIndex !== this._activeMonitor && monitorIndex >= 0) {
            // Moving the boxes reparents the indicator actors, and reparenting
            // the source actor of an open popup closes that popup. That is
            // what makes ArcMenu shut itself the moment the pointer wanders
            // onto another monitor -- including onto the menu itself, when the
            // menu is wide enough to reach across the monitor edge. Leave
            // _activeMonitor alone and retry on the next tick, so the move
            // happens as soon as the menu is closed.
            if (findOpenPanelMenu(this._panels)) return;

            this._activeMonitor = monitorIndex;
            this._moveBoxes(monitorIndex);
        }
    }

    _moveBoxes(monitorIndex) {
        let primaryIndex = Main.layoutManager.primaryIndex;
        let targetPanel = (monitorIndex === primaryIndex) ? Main.panel : this._panels.find(p => p._monitorIndex === monitorIndex);
        
        if (!targetPanel) return;

        let allPanels = [Main.panel, ...this._panels];
        let boxNames = ['_leftBox', '_centerBox', '_rightBox'];
        
        let animStyle = this._settings.get_string('animation-style');
        let animDuration = this._settings.get_int('animation-duration');
        let isNewSwitch = (this._lastTargetPanel !== targetPanel && this._lastTargetPanel !== null);

        if (targetPanel._omniClock) targetPanel._omniClock.hide();

        for (let boxName of boxNames) {
            let targetBox = targetPanel[boxName];
            
            for (let panel of allPanels) {
                if (panel === targetPanel) continue; 
                
                let sourceBox = panel[boxName];
                if (!sourceBox) continue;

                let children = [...sourceBox.get_children()];
                for (let child of children) {
                    if (child._isOmniPlaceholder) continue;

                    sourceBox.remove_child(child);
                    targetBox.add_child(child); 

                    if (isNewSwitch && animStyle !== 'none') {
                        if (animStyle === 'fade') {
                            child.opacity = 0;
                            child.ease({ opacity: 255, duration: animDuration, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
                        } else if (animStyle === 'slide') {
                            child.translation_y = -Main.panel.height;
                            child.ease({ translation_y: 0, duration: animDuration, mode: Clutter.AnimationMode.EASE_OUT_BACK });
                        } else if (animStyle === 'pop') {
                            child.set_pivot_point(0.5, 0.5);
                            child.scale_x = 0;
                            child.scale_y = 0;
                            child.ease({ scale_x: 1, scale_y: 1, duration: animDuration, mode: Clutter.AnimationMode.EASE_OUT_BACK });
                        }
                    } else {
                        child.opacity = 255;
                        child.translation_y = 0;
                        child.scale_x = 1;
                        child.scale_y = 1;
                    }
                }
            }
        }

        let highlightActive = this._settings.get_boolean('highlight-active');
        let activeColor = this._settings.get_string('active-panel-color');
        let hideInactive = this._settings.get_boolean('hide-inactive-panels');
        let translucentInactive = this._settings.get_boolean('translucent-inactive');
        let inactiveOpacity = this._settings.get_double('inactive-opacity');

        for (let panel of allPanels) {
            let isActive = (panel === targetPanel);
            
            if (isActive && highlightActive) {
                panel.set_style('background-color: ' + activeColor + ';');
            } else {
                panel.set_style(null);
            }

            let targetPanelOpacity = 255;
            if (!isActive) {
                if (hideInactive) targetPanelOpacity = 0;
                else if (translucentInactive) targetPanelOpacity = Math.round(inactiveOpacity * 255);
            }

            if (isNewSwitch && animStyle !== 'none') {
                panel.ease({ opacity: targetPanelOpacity, duration: animDuration, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
            } else {
                panel.opacity = targetPanelOpacity;
            }
            
            panel.reactive = (targetPanelOpacity > 0);

            if (!isActive) {
                if (panel._omniClock) {
                    if (!panel._omniClock._isPrimaryPlaceholder || this._settings.get_boolean('show-clock')) {
                        panel._omniClock.show();
                        if (isNewSwitch && animStyle === 'fade') {
                            panel._omniClock.opacity = 0;
                            panel._omniClock.ease({ opacity: 255, duration: animDuration, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
                        } else {
                            panel._omniClock.opacity = 255;
                        }
                    } else {
                        panel._omniClock.hide();
                    }
                }
            }
        }

        this._lastTargetPanel = targetPanel;

        // St may have dropped :first-child / :last-child from moved indicators
        this._scheduleEdgeFix();

        // After relocating the indicators, re-assert Lilypad's collapsed/expanded
        // state on the now-active monitor so it stays consistent across switches.
        if (this._enabled)
            this._syncLilypadState();
    }

    // Force Lilypad's grouped icons + indicator glyph to match the single
    // 'show-icons' setting (the source of truth) on the currently active panel.
    _syncLilypadState() {
        const ext = Main.extensionManager?.lookup?.('lilypad@shendrew.github.io');
        const lily = ext?.stateObj;
        const cs = lily?._containerService;
        if (!cs) return;

        let show;
        try {
            show = cs._settings.get_boolean('show-icons');
        } catch (e) {
            return;
        }

        try {
            const actors = cs.getGroupedActors();
            for (const actor of actors) {
                if (!actor || !actor.container) continue;
                if (show) actor.container.show();
                else actor.container.hide();
            }
        } catch (e) {}

        try {
            lily._setIcon?.(show);
        } catch (e) {}
    }

    _returnExtensionsToPrimary() {
        let primaryIndex = Main.layoutManager?.primaryIndex;
        if (primaryIndex !== undefined && primaryIndex >= 0) {
            this._activeMonitor = primaryIndex;
            this._lastTargetPanel = null;
            this._moveBoxes(primaryIndex);
        }
    }
}