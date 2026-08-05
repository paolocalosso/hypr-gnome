/**
 * This file is part of Hide Top Bar
 *
 * Copyright 2020 Thomas Vogt
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import Clutter from 'gi://Clutter';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Layout from 'resource:///org/gnome/shell/ui/layout.js';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as PointerWatcher from 'resource:///org/gnome/shell/ui/pointerWatcher.js';
const [major] = Config.PACKAGE_VERSION.split('.');
const shellVersion = Number.parseInt(major);

import * as Convenience from './convenience.js';
import * as Intellihide from './intellihide.js';
import * as DesktopIconsIntegration from './desktopIconsIntegration.js';
const DEBUG = Convenience.DEBUG;

const MessageTray = Main.messageTray;
const PanelBox = Main.layoutManager.panelBox;
const ShellActionMode = (
    Shell.ActionMode ? Shell.ActionMode : Shell.KeyBindingMode
);
const _searchEntryBin = Main.overview._overview._controls._searchEntryBin;

// "Soft" triggers are the ones that fire while the user is actively using the
// desktop. They must never pull the panel away from under the pointer, and
// they must never close a menu that is currently open. Every other trigger
// (shortcut, overview, settings changes, destroy) hides unconditionally.
const SOFT_HIDE_TRIGGERS = ["mouse-left", "intellihide"];

export class PanelVisibilityManager {

    constructor(settings, monitorIndex) {
        this._monitorIndex = monitorIndex;
        this._base_y = PanelBox.y;
        this._settings = settings;
        this._preventHide = false;
        this._showInOverview = true;
        this._intellihideBlock = false;
        this._staticBox = new Clutter.ActorBox();
        this._animationActive = false;
        this._shortcutTimeout = null;
        this._blockerMenu = null;
        this._menuEvent = null;
        this._panelShouldBeVisible = true;

        this._desktopIconsUsableArea = (
            new DesktopIconsIntegration.DesktopIconsUsableAreaClass()
        );
        this._trackFullscreen = null;
        this._unredirectDisabled = false;
        // Always false: this extension, not the layout manager, decides when
        // the panel is on screen. Letting LayoutManager track fullscreen means
        // it force-hides PanelBox on every restack while a fullscreen window
        // is up, which is what made the panel flicker away over fullscreen
        // Firefox. Whether we may show over a fullscreen window is decided in
        // the pressure barrier handler instead.
        this._updateChromeTracking(false);

        // We lost the original notification's position because of
        // PanelBox->affectsStruts = false and now it appears beneath the
        // top bar, fix it
        this._oldEase = MessageTray._bannerBin.ease;
        MessageTray._bannerBin.ease = (
            function(params) {
                if (params.hasOwnProperty("y") && PanelBox.y >= 0) {
                    params.y += PanelBox.height;
                }
                this._oldEase.apply(MessageTray._bannerBin, arguments);
            }
        ).bind(this);

        this._pointerWatcher = PointerWatcher.getPointerWatcher();
        this._pointerListener = null;

        // Load settings
        this._bindSettingsChanges();
        this._updateSettingsMouseSensitive();
        this._updateSettingsShowInOverview();
        this._intellihide = new Intellihide.Intellihide(
            this._settings, this._monitorIndex,
        );

        this._updateHotCorner(false);
        this._updateStaticBox();
        this._bindTimeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT, 100, this._bindUIChanges.bind(this),
        );
    }

    // LayoutManager's `trackFullscreen` forces PanelBox.visible = false for as
    // long as a fullscreen window is on the monitor, and it re-applies that on
    // every restack / overview transition. That fights with us: the panel we
    // just raised above a fullscreen Firefox got yanked away again after a
    // fraction of a second, without any animation. When the user explicitly
    // asked for the panel to be mouse-sensitive over fullscreen windows, we
    // therefore take over the visibility handling ourselves.
    _updateChromeTracking(trackFullscreen) {
        if(this._trackFullscreen === trackFullscreen) return;
        this._trackFullscreen = trackFullscreen;

        DEBUG("_updateChromeTracking(trackFullscreen=" + trackFullscreen + ")");
        Main.layoutManager.removeChrome(PanelBox);
        Main.layoutManager.addChrome(PanelBox, {
            affectsStruts: false,
            trackFullscreen: trackFullscreen
        });
    }

    // Is there a fullscreen window on the monitor this panel belongs to?
    // Note: the original code asked primaryMonitor, which is the wrong monitor
    // on a multi-head setup.
    _monitorInFullscreen() {
        const monitor = Main.layoutManager.monitors?.[this._monitorIndex]
            ?? Main.layoutManager.primaryMonitor;
        return !!monitor?.inFullscreen;
    }

    // Mutter "unredirects" a fullscreen window: it hands the whole monitor to
    // the window and stops compositing anything drawn above it. When that
    // kicks in, our panel is still visible in the actor tree but simply is not
    // painted any more -- it appears for a moment and then is gone, with no
    // hide() involved at all. Holding a disable_unredirect() reference while
    // the panel is up keeps the compositor honest.
    _setUnredirectDisabled(disabled) {
        if(this._unredirectDisabled === disabled) return;
        try {
            const compositor = global.compositor;
            if(disabled) {
                if(compositor?.disable_unredirect)
                    compositor.disable_unredirect();
                else if(Meta.disable_unredirect_for_display)
                    Meta.disable_unredirect_for_display(global.display);
                else return;
            } else {
                if(compositor?.enable_unredirect)
                    compositor.enable_unredirect();
                else if(Meta.enable_unredirect_for_display)
                    Meta.enable_unredirect_for_display(global.display);
                else return;
            }
        } catch(e) {
            DEBUG("unredirect control unavailable: " + e);
            return;
        }
        DEBUG("_setUnredirectDisabled(" + disabled + ")");
        this._unredirectDisabled = disabled;
    }

    hide(animationTime, trigger) {
        DEBUG("hide(" + trigger + ")");
        if(this._preventHide) return;

        let anchor_y = PanelBox.get_pivot_point()[1],
            delta_y = -PanelBox.height;
        if(anchor_y < 0) delta_y = -delta_y;

        // If the panel is already tucked away there is nothing to protect,
        // and we must not arm a pointer watch that would never be needed.
        const panelIsDown = !PanelBox.visible || (
            !this._animationActive
            && Math.abs(PanelBox.y - (this._base_y + delta_y)) < 1
        );

        if(!panelIsDown && SOFT_HIDE_TRIGGERS.includes(trigger)) {
            // Never hide the panel while the pointer is sitting on it. This
            // used to happen with maximized windows: showing the panel makes
            // intellihide re-evaluate the overlap and the resulting
            // 'status-changed' hid the panel again a fraction of a second
            // after it appeared, even with the pointer standing still.
            if(this._isHovering(...global.get_pointer())) {
                DEBUG("hide(" + trigger + ") blocked: pointer on panel");
                // Keep watching the pointer so we hide as soon as it leaves.
                this._addPointerWatch();
                return;
            }

            // Never hide the panel while one of its menus is open, otherwise
            // the menu gets closed from under the user as soon as the pointer
            // moves off the panel and into the menu itself.
            const menu = this._getOpenPanelMenu();
            if(menu) {
                this._waitForMenu(menu);
                return;
            }
        }

        this._removePointerWatch();
        this._panelShouldBeVisible = false;

        if(this._animationActive) {
            PanelBox.remove_all_transitions();
            this._animationActive = false;
        }

        this._animationActive = true;
        PanelBox.ease({
            y: this._base_y + delta_y,
            duration: animationTime * 1000,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                this._animationActive = false;
                if (!this._settings.get_boolean('keep-round-corners')) {
                    PanelBox.hide();
                }
                this._setUnredirectDisabled(false);
                this._updateHotCorner(true);
            }
        });
    }

    show(animationTime, trigger) {
        DEBUG("show(" + trigger + ") pointer=" + global.get_pointer()
              + " panelBox=[x=" + PanelBox.x + " y=" + PanelBox.y
              + " w=" + PanelBox.width + " h=" + PanelBox.height
              + " visible=" + PanelBox.visible + "]"
              + " fullscreen=" + this._monitorInFullscreen()
              + " preventHide=" + this._preventHide);
        if(trigger == "mouse-enter"
           && this._settings.get_boolean('mouse-triggers-overview')) {
            Main.overview.show();
        }

        if(this._animationActive) {
            PanelBox.remove_all_transitions();
            this._animationActive = false;
        }

        this._updateHotCorner(false);
        this._panelShouldBeVisible = true;
        this._setUnredirectDisabled(true);
        PanelBox.show();
        if(trigger == "destroy"
           || (
               trigger == "showing-overview"
               && global.get_pointer()[1] < PanelBox.height
               && this._settings.get_boolean('hot-corner')
              )
          ) {
            PanelBox.y = this._base_y;
        } else {
            this._animationActive = true;
            PanelBox.ease({
                y: this._base_y,
                duration: animationTime * 1000,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    this._animationActive = false;
                    this._updateStaticBox();

                    const mouse = global.get_pointer();

                    if(!this._isHovering(...mouse))
                    {
                        // The cursor has already left the panel, so we can
                        // start hiding the panel immediately.
                        this._handleMenus();
                    }
                    else
                    {
                        // The cursor is still on the panel. Start watching the
                        // pointer so we know when it leaves the panel.
                        this._addPointerWatch();
                    }
                }
            });
        }
    }

    // Whether the pointer is inside the area the panel occupies when shown.
    // Computed live from PanelBox instead of from _staticBox: _staticBox is
    // only refreshed when a show animation completes, so it can be stale --
    // notably when the shell had forced PanelBox hidden (fullscreen windows).
    _isHovering(x, y) {
        const anchor_y = PanelBox.get_pivot_point()[1];
        const top = this._base_y - anchor_y;
        const height = PanelBox.height || Main.panel.height || 0;
        const left = PanelBox.x;
        const width = PanelBox.width
            || Main.layoutManager.primaryMonitor?.width || 0;

        if(height <= 0 || width <= 0) return false;

        return (    y >= top &&
                    y < top + height &&
                    x >= left &&
                    x < left + width );
    }

    _addPointerWatch() {
        if(!this._pointerListener) {
            this._pointerListener = this._pointerWatcher.addWatch(
                10, this._handlePointer.bind(this)
            );
        }
    }

    _removePointerWatch() {
        if(this._pointerListener) {
            if(typeof this._pointerListener.remove === 'function') {
                this._pointerListener.remove();
            } else {
                this._pointerWatcher._removeWatch(this._pointerListener);
            }
            this._pointerListener = null;
        }
    }

    _handlePointer(x, y) {
        if(this._animationActive) return;
        if(this._isHovering(x, y)) return;
        // Stop polling here: hide() decides what to do next (hide right away,
        // or wait for an open menu to be closed) and re-arms the watch itself
        // if the pointer comes back onto the panel.
        this._removePointerWatch();
        this._handleMenus();
    }

    _handleMenus() {
        if(Main.overview.visible) return;
        this.hide(
            this._settings.get_double('animation-time-autohide'),
            "mouse-left"
        );
    }

    // A real, currently open PopupMenu. Deliberately strict: a false positive
    // here would keep the panel visible forever.
    _isOpenMenu(obj) {
        if(!obj || typeof obj !== 'object') return null;
        if(obj.isOpen !== true) return null;
        if(typeof obj.close !== 'function') return null;
        if(typeof obj.connect !== 'function') return null;
        if(typeof obj.disconnect !== 'function') return null;
        const actor = obj.actor;
        if(actor && actor.visible === false) return null;
        return obj;
    }

    // Returns the open menu of the top bar, or null. Besides the standard
    // Main.panel.menuManager, this also looks at the private PopupMenuManager
    // that some extensions install on their own panel button: ArcMenu creates
    // its button with PanelMenu.Button(0.5, null, true), so `button.menu` is
    // null and its real popup (`button.arcMenu`) is registered only with
    // `button.menuManager` -- invisible to Main.panel.menuManager.activeMenu.
    _getOpenPanelMenu() {
        let menu = this._isOpenMenu(Main.panel.menuManager?.activeMenu);
        if(menu) return menu;

        const buttons = [];
        const statusArea = Main.panel.statusArea;
        if(statusArea) {
            for(const role in statusArea) {
                try {
                    if(statusArea[role]) buttons.push(statusArea[role]);
                } catch(e) { /* ignore */ }
            }
        }
        for(const box of [Main.panel._leftBox, Main.panel._centerBox,
                          Main.panel._rightBox]) {
            if(!box) continue;
            for(const child of box.get_children()) {
                const button = child._delegate;
                if(button && !buttons.includes(button)) buttons.push(button);
            }
        }

        for(const button of buttons) {
            try {
                menu = this._isOpenMenu(button.menuManager?.activeMenu)
                    || this._isOpenMenu(button.arcMenu)
                    || this._isOpenMenu(button.arcMenuContextMenu)
                    || this._isOpenMenu(button.menu);
            } catch(e) {
                continue;
            }
            if(menu) {
                DEBUG("blocked by menu of " + (button.constructor?.name ?? "?"));
                return menu;
            }
        }

        return null;
    }

    _clearBlockerMenu() {
        if(this._blockerMenu && this._menuEvent) {
            try { this._blockerMenu.disconnect(this._menuEvent); }
            catch(e) { /* menu already destroyed */ }
        }
        this._blockerMenu = null;
        this._menuEvent = null;
    }

    _waitForMenu(menu) {
        if(this._blockerMenu === menu) return;
        this._clearBlockerMenu();
        this._blockerMenu = menu;
        this._menuEvent = menu.connect('open-state-changed', (m, open) => {
            if(open) return;
            this._clearBlockerMenu();
            this._handleMenus();
        });
    }

    _handleShortcut() {
        let delay_time = this._settings.get_double('shortcut-delay');
        if(this._shortcutTimeout) {
            if(this._shortcutTimeout !== true) {
                GLib.source_remove(this._shortcutTimeout);
            }
            this._shortcutTimeout = null;
            if(delay_time < 0.05
               || this._settings.get_boolean('shortcut-toggles')) {
                this._intellihideBlock = false;
                this._preventHide = false;
                this.hide(
                    this._settings.get_double('animation-time-autohide'),
                    "shortcut"
                );
                return;
            }
        }

        // If setting 'shortcut-toggles' is false, repeatedly pressing the
        // shortcut should prevent the bar from hiding
        if(!this._preventHide || this._intellihideBlock) {
            this._intellihideBlock = true;
            this._preventHide = true;

            if(delay_time > 0.05) {
                let show_time = Math.min(
                  this._settings.get_double('animation-time-autohide'),
                  Math.max(0.1, delay_time/5.0));
                this.show(show_time, "shortcut");

                this._shortcutTimeout = GLib.timeout_add(
                    GLib.PRIORITY_DEFAULT, delay_time*1200,
                    () => {
                        this._preventHide = false;
                        this._intellihideBlock = false;
                        this._handleMenus();
                        this._shortcutTimeout = null;
                        return false;
                    }
                );
            } else {
                this.show(
                    this._settings.get_double('animation-time-autohide'),
                    "shortcut"
                );
                this._shortcutTimeout = true;
            }
            // Key-focus the "Activities" button
            //  Currently, this is deactivated because we can't make sure that
            //  the panel doesn't hide as long as it has the key focus.
            // Main -> panel -> _leftBox -> (StBin) -> (panel-button)
            // Main.panel._leftBox.first_child.first_child.grab_key_focus();
        }
    }

    _disablePressureBarrier() {
        this._removePointerWatch();

        if(this._panelBarrier && this._panelPressure) {
            this._panelPressure.removeBarrier(this._panelBarrier);
            this._panelBarrier.destroy();
            this._panelBarrier = null;
        }
    }

    _initPressureBarrier() {
        this._panelPressure = new Layout.PressureBarrier(
            this._settings.get_int('pressure-threshold'),
            this._settings.get_int('pressure-timeout'),
            ShellActionMode.NORMAL
        );
        this._panelPressure.connect(
            'trigger',
            (barrier) => {
                if (
                    this._monitorInFullscreen()
                    && !this._settings.get_boolean(
                        'mouse-sensitive-fullscreen-window'
                    )
                ) {
                    DEBUG("barrier ignored: monitor is in fullscreen");
                    return;
                }
                this.show(
                    this._settings.get_double('animation-time-autohide'),
                    "mouse-enter"
                );
            }
        );
        let anchor_y = PanelBox.get_pivot_point()[1],
            direction = Meta.BarrierDirection.POSITIVE_Y;
        if(anchor_y < 0) {
            anchor_y -= PanelBox.height;
            direction = Meta.BarrierDirection.NEGATIVE_Y;
        }
        this._panelBarrier = new Meta.Barrier({
            ...(shellVersion === 45  ? { display: global.display } : { backend: global.backend }),
            x1: PanelBox.x,
            x2: PanelBox.x + PanelBox.width,
            y1: this._base_y - anchor_y,
            y2: this._base_y - anchor_y,
            directions: direction
        });
        this._panelPressure.addBarrier(this._panelBarrier);
    }

    _updateStaticBox() {
        DEBUG("_updateStaticBox()");
        let anchor_y = PanelBox.get_pivot_point()[1];
        this._staticBox.init_rect(
            PanelBox.x, PanelBox.y-anchor_y, PanelBox.width, PanelBox.height
        );
        this._intellihide.updateTargetBox(this._staticBox);
        this._desktopIconsUsableArea.resetMargins();
        this._desktopIconsUsableArea.setMargins(-1, PanelBox.height, 0, 0, 0);
    }

    _updateHotCorner(panel_hidden) {
        let HotCorner = null;
        for(let i = 0; i < Main.layoutManager.hotCorners.length; i++){
          let hc = Main.layoutManager.hotCorners[i];
          if(hc){
            HotCorner = hc;
            break;
          }
        }
        if(HotCorner){
          if(!panel_hidden || this._settings.get_boolean('hot-corner')) {
              HotCorner.setBarrierSize(PanelBox.height);
          } else {
              GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, function () {
                  HotCorner.setBarrierSize(0)
              });
          }
        }
    }

    _updateSettingsHotCorner() {
        this.hide(0.1, "hot-corner-setting-changed");
    }

    _updateSettingsMouseSensitive() {
        if(this._settings.get_boolean('mouse-sensitive')) {
            this._disablePressureBarrier();
            this._initPressureBarrier();
        } else this._disablePressureBarrier();
    }

    _updateSettingsShowInOverview() {
        this._showInOverview = this._settings.get_boolean('show-in-overview');
        this._updateSearchEntryPadding();
    }

    _updateSearchEntryPadding() {
        if (!_searchEntryBin) return;
        if (!Main.layoutManager.primaryMonitor) return;
        const scale = Main.layoutManager.primaryMonitor.geometry_scale;
        const offset = PanelBox.height / scale;
        _searchEntryBin.set_style(
            this._showInOverview ? `padding-top: ${offset}px;` : null
        );
    }

    _updateIntellihideStatus() {
        if(this._settings.get_boolean('enable-intellihide')) {
            this._intellihideBlock = false;
            this._preventHide = false;
            this._intellihide.enable();
        } else {
            this._intellihide.disable();
            this._intellihideBlock = true;
            this._preventHide = false;
            this.hide(0, "init");
        }
    }

    _updatePreventHide() {
        if(this._intellihideBlock) return;

        this._preventHide = !this._intellihide.getOverlapStatus();
        DEBUG("_updatePreventHide -> preventHide=" + this._preventHide);
        let animTime = this._settings.get_double('animation-time-autohide');
        if(this._preventHide) {
            if (this._showInOverview || !Main.overview.visible)
                this.show(animTime, "intellihide");
        } else if(!Main.overview.visible)
            this.hide(animTime, "intellihide");
    }

    _bindUIChanges() {
        this._signalsHandler = new Convenience.GlobalSignalsHandler();
        this._signalsHandler.add(
            [
                Main.overview,
                'showing',
                () => {
                    if(this._showInOverview) {
                        this.show(
                            this._settings.get_double(
                                'animation-time-overview'
                            ),
                            "showing-overview"
                        );
                    }
                }
            ],
            [
                Main.overview,
                'hiding',
                () => {
                    this.hide(
                        this._settings.get_double('animation-time-overview'),
                        "hiding-overview"
                    );
                }
            ],
            [
                Main.panel,
                'leave-event',
                this._handleMenus.bind(this)
            ],
            [
                PanelBox,
                'notify::anchor-y',
                () => {
                    this._updateStaticBox();
                    this._updateSettingsMouseSensitive();
                }
            ],
            [
                PanelBox,
                'notify::height',
                this._updateSearchEntryPadding.bind(this)
            ],
            [
                PanelBox,
                'notify::visible',
                () => {
                    // Safety net for the fullscreen case: if anything else
                    // hides the panel actor while we mean to be showing it,
                    // put it back. Without this the panel raised over a
                    // fullscreen window vanishes again on the next restack.
                    if(!this._panelShouldBeVisible) return;
                    if(PanelBox.visible) return;
                    DEBUG("PanelBox was hidden externally, restoring it");
                    PanelBox.show();
                }
            ],
            [
                Main.layoutManager,
                'monitors-changed',
                () => {
                    this._base_y = PanelBox.y;
                    this._updateStaticBox();
                    this._updateSettingsMouseSensitive();
                }
            ],
            [
                this._intellihide,
                'status-changed',
                this._updatePreventHide.bind(this)
            ],
            [
                global.display,
                'in-fullscreen-changed',
                () => {
                    DEBUG("in-fullscreen-changed -> "
                          + this._monitorInFullscreen());
                    // We no longer let LayoutManager hide the panel for us, so
                    // enforce the "don't show over fullscreen" preference here.
                    if(this._monitorInFullscreen()
                       && !this._settings.get_boolean(
                           'mouse-sensitive-fullscreen-window')) {
                        this.hide(0, "fullscreen");
                    }
                }
            ]
        );

        Main.wm.addKeybinding("shortcut-keybind",
            this._settings, Meta.KeyBindingFlags.NONE,
            ShellActionMode.NORMAL,
            this._handleShortcut.bind(this)
        );

        if (!PanelBox.has_allocation()) {
          // after login, allocating the panel can take a second or two
          let tmp_handle = PanelBox.connect("notify::allocation", () => {
            this._updateIntellihideStatus();
            PanelBox.disconnect(tmp_handle);
          });
        } else {
          this._updateIntellihideStatus();
        }

        this._bindTimeoutId = 0;
        return false;
    }

    _bindSettingsChanges() {
        this._signalsHandler = new Convenience.GlobalSignalsHandler();
        this._signalsHandler.addWithLabel("settings",
            [
                this._settings,
                'changed::hot-corner',
                this._updateSettingsHotCorner.bind(this)
            ],
            [
                this._settings,
                'changed::mouse-sensitive',
                this._updateSettingsMouseSensitive.bind(this)
            ],
            [
                this._settings,
                'changed::mouse-sensitive-fullscreen-window',
                () => {
                    if(this._monitorInFullscreen()
                       && !this._settings.get_boolean(
                           'mouse-sensitive-fullscreen-window')) {
                        this.hide(0, "fullscreen");
                    }
                }
            ],
            [
                this._settings,
                'changed::pressure-timeout',
                this._updateSettingsMouseSensitive.bind(this)
            ],
            [
                this._settings,
                'changed::pressure-threshold',
                this._updateSettingsMouseSensitive.bind(this)
            ],
            [
                this._settings,
                'changed::show-in-overview',
                this._updateSettingsShowInOverview.bind(this)
            ],
            [
                this._settings,
                'changed::enable-intellihide',
                this._updateIntellihideStatus.bind(this)
            ],
            [
                this._settings,
                'changed::enable-active-window',
                this._updateIntellihideStatus.bind(this)
            ]
        );
    }

    destroy() {
        if (this._bindTimeoutId) {
            GLib.source_remove(this._bindTimeoutId);
            this._bindTimeoutId = 0;
        }
        this._clearBlockerMenu();
        this._intellihide.destroy();
        this._signalsHandler.destroy();
        Main.wm.removeKeybinding("shortcut-keybind");
        this._disablePressureBarrier();
        if (_searchEntryBin) {
          _searchEntryBin.style = null;
        }

        MessageTray._bannerBin.ease = this._oldEase;
        this.show(0, "destroy");
        this._setUnredirectDisabled(false);

        Main.layoutManager.removeChrome(PanelBox);
        Main.layoutManager.addChrome(PanelBox, {
            affectsStruts: true,
            trackFullscreen: true
        });
        this._desktopIconsUsableArea.destroy();
        this._desktopIconsUsableArea = null;
    }
};
