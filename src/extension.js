// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 Paolo Calosso
// Shell Desktop Icons — desktop icons drawn by GNOME Shell itself.
//
// Unlike DING, nothing here is a window: the icons are Clutter actors in the
// Shell's background group, between the wallpaper and the windows. Window
// effects (Rounded Window Corners, Blur my Shell) therefore never see them,
// and menus are ordinary Shell popup menus.

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {DesktopManager} from './desktopManager.js';

export default class ShellDesktopIcons extends Extension {
    enable() {
        this.initTranslations();
        if (Main.layoutManager._startingUp) {
            this._startupId = Main.layoutManager.connect('startup-complete', () => {
                Main.layoutManager.disconnect(this._startupId);
                this._startupId = 0;
                this._start();
            });
        } else {
            this._start();
        }
    }

    _start() {
        this._manager = new DesktopManager(this);
    }

    disable() {
        if (this._startupId) {
            Main.layoutManager.disconnect(this._startupId);
            this._startupId = 0;
        }
        this._manager?.destroy();
        this._manager = null;
    }
}
