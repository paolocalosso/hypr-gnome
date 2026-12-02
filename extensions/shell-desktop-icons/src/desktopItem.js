// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 Paolo Calosso
// One icon on the desktop: a file or folder in ~/Desktop, or one of the
// special entries (Home, Trash, a mounted drive).

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

export const Kind = Object.freeze({
    FILE: 'file',
    HOME: 'home',
    TRASH: 'trash',
    MOUNT: 'mount',
});

export class DesktopItem {
    /**
     * @param {object} params
     * @param {string} params.id - stable key (file URI, or special id)
     * @param {string} params.kind - one of Kind
     * @param {Gio.File} params.file
     * @param {Gio.FileInfo} [params.info]
     * @param {Gio.Mount} [params.mount]
     */
    constructor(params) {
        Object.assign(this, {info: null, mount: null}, params);
        this.selected = false;
        this.grid = null;
        this.cell = null;    // [col, row] in this.grid
        this.cut = false;

        this.actor = new St.Widget({
            style_class: 'sdi-item',
            layout_manager: new Clutter.BoxLayout({orientation: Clutter.Orientation.VERTICAL}),
            reactive: true,
            track_hover: true,
            x_expand: false,
        });
        this.actor._sdiItem = this;

        this._icon = new St.Icon({
            style_class: 'sdi-icon',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this.actor.add_child(this._icon);

        this._label = new St.Label({
            style_class: 'sdi-label',
            x_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        const text = this._label.clutter_text;
        text.line_wrap = true;
        text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        text.ellipsize = Pango.EllipsizeMode.END;
        text.line_alignment = Pango.Alignment.CENTER;
        this.actor.add_child(this._label);

        this._customIcon = null;
        this.refresh();
    }

    get isFile() {
        return this.kind === Kind.FILE;
    }

    get isDirectory() {
        if (this.kind !== Kind.FILE)
            return true;
        return this.info?.get_file_type() === Gio.FileType.DIRECTORY;
    }

    /** True for a .desktop launcher. */
    get isLauncher() {
        return this.isFile && this.file.get_basename().endsWith('.desktop') &&
            this.info?.get_content_type() === 'application/x-desktop';
    }

    get isTrustedLauncher() {
        return this.isLauncher &&
            this.info?.get_attribute_string('metadata::trusted') === 'true' &&
            this.info?.get_attribute_boolean('access::can-execute');
    }

    /** Files can be dropped onto folders, Home, the Trash and drives. */
    get acceptsDrop() {
        return this.isDirectory;
    }

    get displayName() {
        switch (this.kind) {
        case Kind.HOME:
            return _('Home');
        case Kind.TRASH:
            return _('Trash');
        case Kind.MOUNT:
            return this.mount.get_name();
        }
        if (this.isLauncher) {
            const app = this._launcherInfo();
            if (app)
                return app.get_name();
        }
        return this.info?.get_display_name() ?? this.file.get_basename();
    }

    _launcherInfo() {
        try {
            return Gio.DesktopAppInfo.new_from_filename(this.file.get_path());
        } catch (e) {
            return null;
        }
    }

    _gicon() {
        if (this._customIcon)
            return this._customIcon;
        switch (this.kind) {
        case Kind.HOME:
            return Gio.ThemedIcon.new('user-home');
        case Kind.TRASH: {
            const count = this.info?.get_attribute_uint32('trash::item-count') ?? 0;
            return Gio.ThemedIcon.new(count > 0 ? 'user-trash-full' : 'user-trash');
        }
        case Kind.MOUNT:
            return this.mount.get_icon();
        }
        if (this.isLauncher) {
            const icon = this._launcherInfo()?.get_icon();
            if (icon)
                return icon;
        }
        return this.info?.get_icon() ?? Gio.ThemedIcon.new('text-x-generic');
    }

    /** Use a thumbnail (or any icon) instead of the type icon. */
    setCustomIcon(icon) {
        this._customIcon = icon;
        this._icon.gicon = this._gicon();
    }

    update(info) {
        this.info = info;
        this.refresh();
    }

    refresh() {
        this._icon.gicon = this._gicon();
        this._label.text = this.displayName;
        this.actor.opacity = this.cut ? 140 : 255;
        if (this.info?.get_is_symlink())
            this.actor.add_style_class_name('symlink');
        else
            this.actor.remove_style_class_name('symlink');
    }

    setGeometry(cellWidth, cellHeight, iconSize) {
        this._icon.icon_size = iconSize;
        this.actor.width = cellWidth;
        this.actor.min_height = cellHeight;
    }

    setSelected(selected) {
        if (this.selected === selected)
            return;
        this.selected = selected;
        if (selected) {
            this.actor.add_style_pseudo_class('selected');
            // The full name may run past the cell: draw it above neighbours.
            this.actor.get_parent()?.set_child_above_sibling(this.actor, null);
        } else {
            this.actor.remove_style_pseudo_class('selected');
        }
    }

    setDropTarget(on) {
        if (on)
            this.actor.add_style_pseudo_class('drop');
        else
            this.actor.remove_style_pseudo_class('drop');
    }

    setCut(cut) {
        this.cut = cut;
        this.actor.opacity = cut ? 140 : 255;
    }

    destroy() {
        this.actor._sdiItem = null;
        this.actor.destroy();
    }
}
