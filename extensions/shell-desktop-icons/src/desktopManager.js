// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 Paolo Calosso
// Owns the desktop: one grid per monitor, the items (files in ~/Desktop plus
// Home, Trash and mounted drives), selection, dragging, rubber-band
// selection and the context menus.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {gettext as _, ngettext} from 'resource:///org/gnome/shell/extensions/extension.js';

import {DesktopGrid} from './desktopGrid.js';
import {DesktopItem, Kind} from './desktopItem.js';
import {ConfirmDialog, NameDialog} from './dialogs.js';
import * as FileOps from './fileOps.js';
import {Thumbnailer} from './thumbnails.js';

function showInLabel(desktop) {
    const name = FileOps.fileManagerName();
    if (!name)
        return desktop ? _('Show Desktop in Files') : _('Show in Files');
    return (desktop ? _('Show Desktop in %s') : _('Show in %s')).replace('%s', name);
}

/**
 * Wrap an actor event handler: an exception would make the signal return
 * EVENT_PROPAGATE, so the press would fall through to the grid below and
 * start a rubber band instead of a drag. Log it and stop the event instead.
 */
function guarded(handler) {
    return (_actor, event) => {
        try {
            return handler(event);
        } catch (e) {
            console.error(`[Shell Desktop Icons] ${e}\n${e.stack}`);
            return Clutter.EVENT_STOP;
        }
    };
}

let mouseSettings = null;

/** [time in ms, distance in px] for a double click. */
function doubleClickLimits() {
    // ClutterSettings is not exposed the same way in every Mutter release.
    try {
        const settings = Clutter.Settings.get_default();
        if (settings && Number.isFinite(settings.double_click_time))
            return [settings.double_click_time, settings.double_click_distance ?? DRAG_THRESHOLD];
    } catch (e) {
        // Fall back to the GNOME mouse setting below.
    }
    try {
        mouseSettings ??= new Gio.Settings({schema_id: 'org.gnome.desktop.peripherals.mouse'});
        return [mouseSettings.get_int('double-click'), St.Settings.get().drag_threshold];
    } catch (e) {
        return [400, DRAG_THRESHOLD];
    }
}

function terminalLabel() {
    return FileOps.hasTabby() ? _('Open in Tabby') : _('Open in Terminal');
}

const POS_ATTR = 'metadata::shell-desktop-icons-position';
const ATTRIBUTES = [
    'standard::name', 'standard::display-name', 'standard::type', 'standard::icon',
    'standard::content-type', 'standard::is-hidden', 'standard::is-backup',
    'standard::is-symlink', 'time::modified', 'access::can-execute', 'access::can-trash',
    'access::can-rename', 'access::can-delete', 'metadata::trusted', POS_ATTR,
    'thumbnail::path', 'thumbnail::is-valid', 'thumbnail::failed',
].join(',');

// [icon size, cell width, cell height] per icon-size setting.
const SIZES = {
    small: [48, 96, 100],
    standard: [64, 112, 120],
    large: [96, 144, 156],
};

const DRAG_THRESHOLD = 8;
const RELOAD_DELAY = 150;

const HOME_ID = 'special:home';
const TRASH_ID = 'special:trash';

export class DesktopManager {
    constructor(extension) {
        this._extension = extension;
        this._settings = extension.getSettings();
        this._items = new Map();
        this._grids = [];
        this._selection = new Set();
        this._pending = new Map();
        this._sources = new Set();
        this._signals = [];
        this._cancellable = new Gio.Cancellable();
        this._thumbnailer = new Thumbnailer();
        this._press = null;
        this._rubber = null;
        this._menu = null;
        this._destroyed = false;

        const desktopPath = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP) ??
            GLib.build_filenamev([GLib.get_home_dir(), 'Desktop']);
        this._desktopDir = Gio.File.new_for_path(desktopPath);
        if (!this._desktopDir.query_exists(null)) {
            try {
                this._desktopDir.make_directory_with_parents(null);
            } catch (e) {
                console.error(`[Shell Desktop Icons] cannot create ${desktopPath}: ${e.message}`);
            }
        }

        this._bgGroup = Main.layoutManager._backgroundGroup;

        this._createGrids();
        this._connectSignals();
        this._reload();
    }

    // ---------------------------------------------------------------- setup

    _connect(object, signal, callback) {
        this._signals.push([object, object.connect(signal, callback)]);
    }

    _connectSignals() {
        this._connect(Main.layoutManager, 'monitors-changed', () => {
            this._createGrids();
            this._relayout();
        });
        this._connect(global.display, 'workareas-changed', () => this._schedule('relayout', () => this._relayout()));
        // A new wallpaper actor goes to the bottom, but keep the icons on top
        // of anything else added to the background group.
        this._connect(this._bgGroup, 'child-added', () => this._raise());
        this._connect(this._settings, 'changed', (_s, key) => {
            if (key === 'icon-size')
                this._relayout();
            else if (key !== 'special-positions' && key !== 'lock-positions')
                this._scheduleReload();
        });

        this._dirMonitor = this._desktopDir.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
        this._connect(this._dirMonitor, 'changed', () => this._scheduleReload());

        this._trashMonitor = Gio.File.new_for_uri('trash:///')
            .monitor_directory(Gio.FileMonitorFlags.NONE, null);
        this._connect(this._trashMonitor, 'changed', () => this._schedule('trash', () => this._refreshTrash()));

        this._volumeMonitor = Gio.VolumeMonitor.get();
        for (const signal of ['mount-added', 'mount-removed', 'mount-changed'])
            this._connect(this._volumeMonitor, signal, () => this._scheduleReload());
    }

    _createGrids() {
        this._endPress();
        this._endRubber();
        // Keep the items: take their actors out before the grids go away.
        for (const item of this._items.values()) {
            item.actor.get_parent()?.remove_child(item.actor);
            item.grid = null;
            item.cell = null;
        }
        for (const grid of this._grids)
            grid.destroy();
        this._grids = Main.layoutManager.monitors.map((_m, i) => {
            const grid = new DesktopGrid(i);
            this._bgGroup.add_child(grid.actor);
            grid.actor.connect('button-press-event', guarded(e => this._onGridPress(grid, e)));
            grid.actor.connect('motion-event', guarded(e => this._onRubberMotion(grid, e)));
            grid.actor.connect('button-release-event', guarded(e => this._onRubberRelease(grid, e)));
            return grid;
        });
        this._raise();
    }

    _raise() {
        for (const grid of this._grids)
            this._bgGroup.set_child_above_sibling(grid.actor, null);
    }

    _schedule(name, callback, delay = RELOAD_DELAY) {
        if (this._destroyed)
            return;
        const key = `_source_${name}`;
        if (this[key])
            return;
        this[key] = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._sources.delete(this[key]);
            this[key] = 0;
            callback();
            return GLib.SOURCE_REMOVE;
        });
        this._sources.add(this[key]);
    }

    _scheduleReload() {
        this._schedule('reload', () => this._reload());
    }

    _sizes() {
        return SIZES[this._settings.get_string('icon-size')] ?? SIZES.standard;
    }

    _primaryGrid() {
        return this._grids[Main.layoutManager.primaryIndex] ?? this._grids[0];
    }

    _gridsInOrder() {
        const primary = this._primaryGrid();
        return [primary, ...this._grids.filter(g => g !== primary)];
    }

    _gridAt(x, y) {
        return this._grids.find(g => g.containsStagePoint(x, y)) ?? null;
    }

    // -------------------------------------------------------------- loading

    _reload() {
        if (this._destroyed)
            return;
        this._desktopDir.enumerate_children_async(ATTRIBUTES, Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, this._cancellable, (_d, res) => {
                let enumerator;
                try {
                    enumerator = this._desktopDir.enumerate_children_finish(res);
                } catch (e) {
                    if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        console.error(`[Shell Desktop Icons] reading desktop: ${e.message}`);
                    return;
                }
                const entries = [];
                const next = () => {
                    enumerator.next_files_async(100, GLib.PRIORITY_DEFAULT, this._cancellable, (_e, r) => {
                        let infos;
                        try {
                            infos = enumerator.next_files_finish(r);
                        } catch (e) {
                            return;
                        }
                        if (infos.length > 0) {
                            for (const info of infos)
                                entries.push([enumerator.get_child(info), info]);
                            next();
                            return;
                        }
                        enumerator.close_async(GLib.PRIORITY_DEFAULT, null, null);
                        this._sync(entries);
                    });
                };
                next();
            });
    }

    /** Make the item set match the given files plus the special entries. */
    _sync(entries) {
        if (this._destroyed)
            return;
        const showHidden = this._settings.get_boolean('show-hidden');
        const wanted = new Map();

        if (this._settings.get_boolean('show-home')) {
            wanted.set(HOME_ID, {kind: Kind.HOME, file: Gio.File.new_for_path(GLib.get_home_dir())});
        }
        if (this._settings.get_boolean('show-trash'))
            wanted.set(TRASH_ID, {kind: Kind.TRASH, file: Gio.File.new_for_uri('trash:///')});
        if (this._settings.get_boolean('show-volumes')) {
            for (const mount of this._volumeMonitor.get_mounts()) {
                if (mount.is_shadowed())
                    continue;
                const root = mount.get_root();
                if (root.get_path() === '/')
                    continue;
                wanted.set(`mount:${root.get_uri()}`, {kind: Kind.MOUNT, file: root, mount});
            }
        }
        for (const [file, info] of entries) {
            if (!showHidden && (info.get_is_hidden() || info.get_is_backup()))
                continue;
            wanted.set(file.get_uri(), {kind: Kind.FILE, file, info});
        }

        // Remove what is gone.
        for (const [id, item] of this._items) {
            if (wanted.has(id))
                continue;
            item.grid?.release(item);
            this._selection.delete(item);
            item.destroy();
            this._items.delete(id);
        }

        // Update what stays, create what is new.
        const [iconSize, cellWidth, cellHeight] = this._sizes();
        const added = [];
        for (const [id, params] of wanted) {
            let item = this._items.get(id);
            if (item) {
                if (params.info)
                    item.update(params.info);
                if (params.mount)
                    item.mount = params.mount;
                item.refresh();
            } else {
                item = new DesktopItem({id, ...params});
                item.setGeometry(cellWidth, cellHeight, iconSize);
                this._connectItem(item);
                this._items.set(id, item);
                added.push(item);
            }
            const mtime = item.info?.get_modification_date_time()?.to_unix() ?? 0;
            if (item.isFile && item._thumbMtime !== mtime) {
                item._thumbMtime = mtime;
                this._updateThumbnail(item);
            }
        }

        this._refreshTrash();

        if (this._grids.length && !this._grids[0].columns)
            this._relayout();
        else
            this._placeItems(added);
    }

    _updateThumbnail(item) {
        if (item.isDirectory || item.isLauncher) {
            item.setCustomIcon(null);
            return;
        }
        const icon = this._thumbnailer.lookup(item.file, item.info, ready => {
            if (this._items.get(item.id) === item)
                item.setCustomIcon(ready);
        });
        item.setCustomIcon(icon);
    }

    _refreshTrash() {
        const item = this._items.get(TRASH_ID);
        if (!item)
            return;
        item.file.query_info_async('trash::item-count', Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, this._cancellable, (f, res) => {
                try {
                    const info = f.query_info_finish(res);
                    if (this._items.get(TRASH_ID) === item)
                        item.update(info);
                } catch (e) {
                    // Trash backend not available: keep the empty icon.
                }
            });
    }

    // ------------------------------------------------------------ placement

    _relayout() {
        if (this._destroyed)
            return;
        const [iconSize, cellWidth, cellHeight] = this._sizes();
        for (const grid of this._grids)
            grid.layout(cellWidth, cellHeight);
        for (const item of this._items.values()) {
            item.grid = null;
            item.cell = null;
            item.setGeometry(cellWidth, cellHeight, iconSize);
        }
        this._placeItems([...this._items.values()]);
    }

    _savedPositions() {
        try {
            return JSON.parse(this._settings.get_string('special-positions')) ?? {};
        } catch (e) {
            return {};
        }
    }

    _savedPosition(item) {
        if (item.isFile) {
            const value = item.info?.get_attribute_string(POS_ATTR);
            const m = value?.match(/^(-?\d+),(-?\d+)$/);
            return m ? [Number(m[1]), Number(m[2])] : null;
        }
        const pos = this._savedPositions()[item.id];
        return Array.isArray(pos) && pos.length === 2 ? pos : null;
    }

    _savePosition(item) {
        if (!item.grid)
            return;
        const [x, y] = item.grid.cellStageCenter(...item.cell);
        if (item.isFile) {
            const info = new Gio.FileInfo();
            info.set_attribute_string(POS_ATTR, `${x},${y}`);
            item.file.set_attributes_async(info, Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT, null, (f, res) => {
                    try {
                        f.set_attributes_finish(res);
                        item.info?.set_attribute_string(POS_ATTR, `${x},${y}`);
                    } catch (e) {
                        console.warn(`[Shell Desktop Icons] saving position: ${e.message}`);
                    }
                });
        } else {
            const positions = this._savedPositions();
            positions[item.id] = [x, y];
            this._settings.set_string('special-positions', JSON.stringify(positions));
        }
    }

    _compare(a, b) {
        const order = item => {
            switch (item.kind) {
            case Kind.HOME: return 0;
            case Kind.TRASH: return 1;
            case Kind.MOUNT: return 2;
            default: return item.isDirectory ? 3 : 4;
            }
        };
        return order(a) - order(b) ||
            a.displayName.localeCompare(b.displayName, undefined, {numeric: true, sensitivity: 'base'});
    }

    _placeItems(items) {
        const positioned = [];
        const rest = [];
        for (const item of items) {
            const pos = this._pending.get(item.id) ?? this._savedPosition(item);
            this._pending.delete(item.id);
            if (pos)
                positioned.push([item, pos]);
            else
                rest.push(item);
        }
        for (const [item, [x, y]] of positioned) {
            const grid = this._gridAt(x, y) ?? this._primaryGrid();
            const cell = grid?.nearestFree(...grid.cellAt(x, y));
            if (cell)
                this._put(item, grid, cell);
            else
                rest.push(item);
        }
        rest.sort((a, b) => this._compare(a, b));
        for (const item of rest) {
            let placed = false;
            for (const grid of this._gridsInOrder()) {
                const cell = grid?.firstFree();
                if (cell) {
                    this._put(item, grid, cell);
                    placed = true;
                    break;
                }
            }
            if (!placed)
                item.actor.hide(); // Desktop full.
        }
    }

    _put(item, grid, cell) {
        grid.place(item, ...cell);
        item.actor.show();
        if (item.selected)
            grid.actor.set_child_above_sibling(item.actor, null);
    }

    _arrange() {
        for (const item of this._items.values()) {
            if (!item.isFile)
                continue;
            const info = new Gio.FileInfo();
            info.set_attribute(POS_ATTR, Gio.FileAttributeType.INVALID, null);
            item.file.set_attributes_async(info, Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT, null, (f, res) => {
                    try {
                        f.set_attributes_finish(res);
                    } catch (e) {
                        // Nothing saved for this file.
                    }
                });
            item.info?.remove_attribute(POS_ATTR);
        }
        this._settings.set_string('special-positions', '{}');
        this._relayout();
    }

    // ------------------------------------------------------------ selection

    _select(items, add = false) {
        if (!add)
            this._clearSelection();
        for (const item of items) {
            item.setSelected(true);
            this._selection.add(item);
        }
    }

    _clearSelection() {
        for (const item of this._selection)
            item.setSelected(false);
        this._selection.clear();
    }

    _toggle(item) {
        if (item.selected) {
            item.setSelected(false);
            this._selection.delete(item);
        } else {
            this._select([item], true);
        }
    }

    _selected() {
        return [...this._selection].filter(i => this._items.get(i.id) === i);
    }

    // --------------------------------------------------------------- events

    _connectItem(item) {
        item.actor.connect('button-press-event', guarded(e => this._onItemPress(item, e)));
        item.actor.connect('motion-event', guarded(e => this._onItemMotion(item, e)));
        item.actor.connect('button-release-event', guarded(e => this._onItemRelease(item, e)));
    }

    _onItemPress(item, event) {
        const button = event.get_button();
        const [x, y] = event.get_coords();
        const ctrl = (event.get_state() & Clutter.ModifierType.CONTROL_MASK) !== 0;

        if (button === Clutter.BUTTON_PRIMARY) {
            if (this._isDoubleClick(item, event) && !ctrl) {
                if (!item.selected)
                    this._select([item]);
                this._openSelection();
                return Clutter.EVENT_STOP;
            }
            if (ctrl) {
                this._toggle(item);
                return Clutter.EVENT_STOP;
            }
            const wasSelected = item.selected;
            if (!wasSelected)
                this._select([item]);
            this._endPress();
            this._press = {
                item, x, y, wasSelected,
                dragging: false,
                grab: global.stage.grab(item.actor),
            };
            return Clutter.EVENT_STOP;
        }

        if (button === Clutter.BUTTON_SECONDARY) {
            if (!item.selected)
                this._select([item]);
            this._openItemMenu(x, y);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    /**
     * Clutter events no longer carry a click count (Mutter 51), so compare
     * with the previous press on the same item, using the system's
     * double-click time and distance.
     */
    _isDoubleClick(item, event) {
        const time = event.get_time();
        const [x, y] = event.get_coords();
        const [maxTime, maxDistance] = doubleClickLimits();
        const last = this._lastClick;
        const double = last && last.item === item &&
            time - last.time <= maxTime &&
            Math.hypot(x - last.x, y - last.y) <= Math.max(maxDistance, DRAG_THRESHOLD);
        // A double click consumes the pair; a third press starts over.
        this._lastClick = double ? null : {item, time, x, y};
        return double;
    }

    _onItemMotion(item, event) {
        const press = this._press;
        if (!press || press.item !== item)
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = event.get_coords();
        const dx = x - press.x, dy = y - press.y;

        if (!press.dragging) {
            if (Math.hypot(dx, dy) < DRAG_THRESHOLD)
                return Clutter.EVENT_STOP;
            this._lastClick = null;
            this._startDrag(press);
        }
        for (const {item: moved} of press.moving) {
            moved.actor.translation_x = dx;
            moved.actor.translation_y = dy;
        }

        const target = this._dropTargetAt(x, y);
        if (target !== press.target) {
            press.target?.setDropTarget(false);
            target?.setDropTarget(true);
            press.target = target;
        }
        return Clutter.EVENT_STOP;
    }

    _startDrag(press) {
        press.dragging = true;
        press.target = null;
        // The actors stay in their grid (so the grab keeps working) and move
        // by translation; grids do not clip, so they can cross monitors.
        press.moving = this._selected().filter(i => i.grid).map(item => {
            const [x, y] = item.actor.get_transformed_position();
            return {item, x, y, grid: item.grid, cell: item.cell};
        });
        for (const {item, grid} of press.moving) {
            grid.release(item);
            grid.actor.set_child_above_sibling(item.actor, null);
            this._bgGroup.set_child_above_sibling(grid.actor, null);
        }
    }

    _dropTargetAt(x, y) {
        for (const item of this._items.values()) {
            if (item.selected || !item.acceptsDrop || !item.grid)
                continue;
            const [ax, ay] = item.actor.get_transformed_position();
            const [w, h] = item.actor.get_transformed_size();
            if (x >= ax && x < ax + w && y >= ay && y < ay + h)
                return item;
        }
        return null;
    }

    _onItemRelease(item, event) {
        const press = this._press;
        if (!press || press.item !== item)
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = event.get_coords();

        if (!press.dragging) {
            // Plain click on an item of a multiple selection: select just it.
            if (press.wasSelected && this._selection.size > 1)
                this._select([item]);
            this._endPress();
            return Clutter.EVENT_STOP;
        }

        // Release the grab before items may be reparented to another grid.
        press.grab?.dismiss();
        press.grab = null;

        const dx = x - press.x, dy = y - press.y;
        const target = press.target;
        target?.setDropTarget(false);

        if (target) {
            // Back where they were; the files then move away on their own.
            for (const moving of press.moving) {
                const cell = moving.grid.nearestFree(...moving.cell);
                if (cell)
                    this._put(moving.item, moving.grid, cell);
                else
                    this._placeItems([moving.item]);
            }
            this._dropOnto(target, press.moving.map(m => m.item));
        } else if (this._settings.get_boolean('lock-positions')) {
            // Locked: only drops onto folders, drives and the Trash count.
            for (const moving of press.moving) {
                const cell = moving.grid.nearestFree(...moving.cell);
                if (cell)
                    this._put(moving.item, moving.grid, cell);
                else
                    this._placeItems([moving.item]);
            }
        } else {
            const [, cellWidth, cellHeight] = this._sizes();
            for (const moving of press.moving) {
                const cx = moving.x + dx + cellWidth / 2;
                const cy = moving.y + dy + cellHeight / 2;
                const grid = this._gridAt(cx, cy) ?? moving.grid;
                const cell = grid.nearestFree(...grid.cellAt(cx, cy)) ??
                    moving.grid.nearestFree(...moving.cell);
                if (cell) {
                    this._put(moving.item, grid, cell);
                    this._savePosition(moving.item);
                } else {
                    this._placeItems([moving.item]);
                }
            }
        }
        this._endPress();
        return Clutter.EVENT_STOP;
    }

    _endPress() {
        const press = this._press;
        this._press = null;
        if (!press)
            return;
        press.grab?.dismiss();
        // Aborted drag (monitors changed, extension disabled): put them back.
        for (const moving of press.moving ?? []) {
            if (moving.item.grid)
                continue;
            moving.item.actor.translation_x = 0;
            moving.item.actor.translation_y = 0;
            press.target?.setDropTarget(false);
            const cell = moving.grid.nearestFree?.(...moving.cell);
            if (cell && moving.grid.actor.get_stage())
                this._put(moving.item, moving.grid, cell);
        }
    }

    _dropOnto(target, items) {
        const files = items.filter(i => i.isFile).map(i => i.file);
        if (files.length === 0)
            return;
        if (target.kind === Kind.TRASH)
            FileOps.trashFiles(files);
        else if (target.kind === Kind.MOUNT)
            FileOps.pasteFiles(files, target.file, false);
        else
            FileOps.moveInto(files, target.file);
    }

    _onGridPress(grid, event) {
        const button = event.get_button();
        const [x, y] = event.get_coords();
        const ctrl = (event.get_state() & Clutter.ModifierType.CONTROL_MASK) !== 0;

        if (button === Clutter.BUTTON_PRIMARY) {
            if (!ctrl)
                this._clearSelection();
            this._endRubber();
            const [gx, gy] = [x - grid.actor.x, y - grid.actor.y];
            const rect = new St.Widget({style_class: 'sdi-rubberband', reactive: false});
            rect.set_position(gx, gy);
            rect.set_size(0, 0);
            grid.actor.add_child(rect);
            this._rubber = {
                grid, rect, gx, gy,
                base: new Set(this._selection),
                grab: global.stage.grab(grid.actor),
            };
            return Clutter.EVENT_STOP;
        }
        if (button === Clutter.BUTTON_SECONDARY) {
            this._clearSelection();
            this._openDesktopMenu(x, y);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _onRubberMotion(grid, event) {
        const rubber = this._rubber;
        if (!rubber || rubber.grid !== grid)
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = event.get_coords();
        const gx = x - grid.actor.x, gy = y - grid.actor.y;
        const x1 = Math.min(gx, rubber.gx), y1 = Math.min(gy, rubber.gy);
        const x2 = Math.max(gx, rubber.gx), y2 = Math.max(gy, rubber.gy);
        rubber.rect.set_position(x1, y1);
        rubber.rect.set_size(x2 - x1, y2 - y1);

        for (const item of this._items.values()) {
            if (item.grid !== grid)
                continue;
            const a = item.actor;
            const inside = a.x < x2 && a.x + a.width > x1 && a.y < y2 && a.y + a.height > y1;
            const want = inside || rubber.base.has(item);
            if (want !== item.selected) {
                item.setSelected(want);
                if (want)
                    this._selection.add(item);
                else
                    this._selection.delete(item);
            }
        }
        return Clutter.EVENT_STOP;
    }

    _onRubberRelease(grid) {
        if (!this._rubber || this._rubber.grid !== grid)
            return Clutter.EVENT_PROPAGATE;
        this._endRubber();
        return Clutter.EVENT_STOP;
    }

    _endRubber() {
        if (!this._rubber)
            return;
        this._rubber.grab?.dismiss();
        this._rubber.rect.destroy();
        this._rubber = null;
    }

    // ---------------------------------------------------------------- menus

    _openMenu(x, y, owner, build) {
        this._closeMenu();
        const menu = new PopupMenu.PopupMenu(Main.layoutManager.dummyCursor, 0, St.Side.TOP);
        menu.actor.add_style_class_name('background-menu');
        menu.actor.add_style_class_name('sdi-menu');
        Main.layoutManager.uiGroup.add_child(menu.actor);
        menu.actor.hide();
        build(menu);

        const manager = new PopupMenu.PopupMenuManager(owner);
        manager.addMenu(menu);
        menu.connect('open-state-changed', (_m, open) => {
            if (open)
                return;
            // Destroy after the close animation and after any activated
            // item's callback has run.
            const id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._sources.delete(id);
                manager.removeMenu(menu);
                menu.destroy();
                if (this._menu?.menu === menu)
                    this._menu = null;
                return GLib.SOURCE_REMOVE;
            });
            this._sources.add(id);
        });
        this._menu = {menu, manager};
        Main.layoutManager.setDummyCursorGeometry(x, y, 0, 0);
        menu.open();
    }

    _closeMenu() {
        this._menu?.menu.close();
    }

    _openDesktopMenu(x, y) {
        const owner = (this._gridAt(x, y) ?? this._primaryGrid()).actor;
        FileOps.getClipboardFiles(clip => {
            if (this._destroyed)
                return;
            this._openMenu(x, y, owner, menu => {
                menu.addAction(_('New Folder…'), () => this._newFolder(x, y));
                const paste = menu.addAction(_('Paste'), () => {
                    if (clip)
                        this._paste(clip, x, y);
                });
                paste.setSensitive(!!clip);
                menu.addAction(_('Select All'), () => this._select([...this._items.values()].filter(i => i.grid)));
                menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
                const locked = this._settings.get_boolean('lock-positions');
                menu.addAction(_('Arrange Icons'), () => this._arrange()).setSensitive(!locked);
                menu.addAction(locked ? _('Unlock Icon Positions') : _('Lock Icon Positions'),
                    () => this._settings.set_boolean('lock-positions', !locked));
                menu.addAction(showInLabel(true), () => FileOps.showFolder(this._desktopDir));
                menu.addAction(terminalLabel(), () => FileOps.openTerminal(this._desktopDir));
                menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
                menu.addSettingsAction(_('Change Background…'), 'gnome-background-panel.desktop');
                menu.addSettingsAction(_('Display Settings'), 'gnome-display-panel.desktop');
                menu.addAction(_('Desktop Icons Settings'), () => this._extension.openPreferences());
            });
        });
    }

    _openItemMenu(x, y) {
        const items = this._selected();
        if (items.length === 0)
            return;
        const owner = items[0].grid?.actor ?? this._primaryGrid().actor;
        const files = items.filter(i => i.isFile);
        const onlyFiles = files.length === items.length;
        const single = items.length === 1 ? items[0] : null;

        this._openMenu(x, y, owner, menu => {
            menu.addAction(items.length > 1
                ? ngettext('Open %d Item', 'Open %d Items', items.length).replace('%d', items.length)
                : _('Open'),
                () => this._openSelection());

            if (single?.kind === Kind.HOME) {
                menu.addAction(terminalLabel(), () => FileOps.openTerminal(single.file));
                menu.addAction(_('Properties'), () => FileOps.showProperties([single.file]));
                return;
            }
            if (single?.kind === Kind.TRASH) {
                const count = single.info?.get_attribute_uint32('trash::item-count') ?? 0;
                const empty = menu.addAction(_('Empty Trash…'), () => this._confirmEmptyTrash());
                empty.setSensitive(count > 0);
                return;
            }
            if (single?.kind === Kind.MOUNT) {
                const mount = single.mount;
                if (mount.can_eject())
                    menu.addAction(_('Eject'), () => this._unmount(mount, true));
                else if (mount.can_unmount())
                    menu.addAction(_('Unmount'), () => this._unmount(mount, false));
                return;
            }
            if (!onlyFiles)
                return;

            if (single)
                this._addOpenWith(menu, single);
            if (single?.isLauncher) {
                const trusted = single.isTrustedLauncher;
                menu.addAction(trusted ? _('Don’t Allow Launching') : _('Allow Launching'),
                    () => FileOps.allowLaunching(single.file, !trusted));
            }

            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            menu.addAction(_('Cut'), () => this._toClipboard(files, true));
            menu.addAction(_('Copy'), () => this._toClipboard(files, false));
            if (single && single.info?.get_attribute_boolean('access::can-rename') !== false)
                menu.addAction(_('Rename…'), () => this._rename(single));

            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            menu.addAction(_('Move to Trash'), () => FileOps.trashFiles(files.map(i => i.file)));
            menu.addAction(_('Delete Permanently…'), () => this._confirmDelete(files));

            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            if (single?.isDirectory)
                menu.addAction(terminalLabel(), () => FileOps.openTerminal(single.file));
            menu.addAction(showInLabel(false), () => FileOps.showInFiles(files.map(i => i.file)));
            menu.addAction(_('Properties'), () => FileOps.showProperties(files.map(i => i.file)));
        });
    }

    _addOpenWith(menu, item) {
        const type = item.info?.get_content_type();
        if (!type)
            return;
        const apps = Gio.AppInfo.get_all_for_type(type).filter(a => a.should_show());
        if (apps.length === 0)
            return;
        const sub = new PopupMenu.PopupSubMenuMenuItem(_('Open With'));
        for (const app of apps)
            sub.menu.addAction(app.get_display_name(), () => FileOps.openWith(app, [item.file]));
        menu.addMenuItem(sub);
    }

    // -------------------------------------------------------------- actions

    _openSelection() {
        for (const item of this._selected()) {
            if (item.kind === Kind.MOUNT)
                FileOps.openFiles([item.mount.get_default_location()]);
            else if (item.isTrustedLauncher)
                FileOps.launchDesktopFile(item.file);
            else
                FileOps.openFiles([item.file]);
        }
    }

    _toClipboard(items, cut) {
        for (const item of this._items.values())
            item.setCut(false);
        if (cut)
            items.forEach(i => i.setCut(true));
        FileOps.setClipboardFiles(items.map(i => i.file), cut);
    }

    _paste(clip, x, y) {
        const dests = FileOps.pasteFiles(clip.files, this._desktopDir, clip.cut);
        for (const dest of dests)
            this._pending.set(dest.get_uri(), [x, y]);
        if (clip.cut) {
            for (const item of this._items.values())
                item.setCut(false);
        }
    }

    _newFolder(x, y) {
        const initial = FileOps.uniqueChild(this._desktopDir, _('New Folder')).get_basename();
        new NameDialog({
            title: _('New Folder'),
            confirmLabel: _('Create'),
            initialName: initial,
            selectBaseName: false,
            allowUnchanged: true,
            exists: name => this._desktopDir.get_child(name).query_exists(null),
            onConfirm: name => this._createFolder(name, x, y),
        }).open();
    }

    _createFolder(name, x, y) {
        const dir = this._desktopDir.get_child(name);
        this._pending.set(dir.get_uri(), [x, y]);
        FileOps.makeDirectory(dir);
    }

    _rename(item) {
        const initial = item.file.get_basename();
        new NameDialog({
            title: item.isDirectory ? _('Rename Folder') : _('Rename File'),
            confirmLabel: _('Rename'),
            initialName: initial,
            selectBaseName: !item.isDirectory,
            exists: name => this._desktopDir.get_child(name).query_exists(null),
            onConfirm: name => {
                // Keep the icon where it is under its new name.
                if (item.grid)
                    this._pending.set(this._desktopDir.get_child(name).get_uri(),
                        item.grid.cellStageCenter(...item.cell));
                FileOps.renameFile(item.file, name);
            },
        }).open();
    }

    _confirmDelete(items) {
        const what = items.length === 1
            ? `“${items[0].displayName}”`
            : ngettext('%d item', '%d items', items.length).replace('%d', items.length);
        new ConfirmDialog({
            title: _('Delete Permanently?'),
            description: _('%s will be deleted permanently. This cannot be undone.').replace('%s', what),
            confirmLabel: _('Delete'),
            onConfirm: () => FileOps.deleteFiles(items.map(i => i.file)),
        }).open();
    }

    _confirmEmptyTrash() {
        new ConfirmDialog({
            title: _('Empty Trash?'),
            description: _('All items in the Trash will be deleted permanently.'),
            confirmLabel: _('Empty Trash'),
            onConfirm: () => FileOps.emptyTrash(),
        }).open();
    }

    _unmount(mount, eject) {
        const done = (m, res) => {
            try {
                if (eject)
                    m.eject_with_operation_finish(res);
                else
                    m.unmount_with_operation_finish(res);
            } catch (e) {
                Main.notifyError(eject ? _('Eject failed') : _('Unmount failed'), e.message);
            }
        };
        if (eject)
            mount.eject_with_operation(Gio.MountUnmountFlags.NONE, null, null, done);
        else
            mount.unmount_with_operation(Gio.MountUnmountFlags.NONE, null, null, done);
    }

    // -------------------------------------------------------------- cleanup

    destroy() {
        this._destroyed = true;
        mouseSettings = null;
        this._cancellable.cancel();
        this._endPress();
        this._endRubber();
        this._closeMenu();
        if (this._menu) {
            this._menu.manager.removeMenu(this._menu.menu);
            this._menu.menu.destroy();
            this._menu = null;
        }
        for (const id of this._sources)
            GLib.source_remove(id);
        this._sources.clear();
        for (const [object, id] of this._signals)
            object.disconnect(id);
        this._signals = [];
        this._dirMonitor?.cancel();
        this._trashMonitor?.cancel();
        this._thumbnailer.destroy();
        for (const item of this._items.values())
            item.destroy();
        this._items.clear();
        this._selection.clear();
        for (const grid of this._grids)
            grid.destroy();
        this._grids = [];
    }
}
