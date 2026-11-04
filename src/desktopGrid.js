// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 Paolo Calosso
// The icon grid of one monitor: a transparent, reactive actor covering the
// monitor inside the Shell's background group (above the wallpaper, below
// every window), with a cell grid laid over the monitor's work area.

import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const MARGIN = 8;

export class DesktopGrid {
    constructor(monitorIndex) {
        this.monitorIndex = monitorIndex;
        this.actor = new St.Widget({
            style_class: 'sdi-grid',
            reactive: true,
            x_expand: false,
            y_expand: false,
        });
        this.actor._sdiGrid = this;
        this._cells = [];
        this.columns = 0;
        this.rows = 0;
    }

    /** Recompute geometry; all cells become free (the caller re-places). */
    layout(cellWidth, cellHeight) {
        const monitor = Main.layoutManager.monitors[this.monitorIndex];
        const work = Main.layoutManager.getWorkAreaForMonitor(this.monitorIndex);
        this.actor.set_position(monitor.x, monitor.y);
        this.actor.set_size(monitor.width, monitor.height);

        this.cellWidth = cellWidth;
        this.cellHeight = cellHeight;
        // Grid origin, relative to the monitor.
        this.originX = work.x - monitor.x + MARGIN;
        this.originY = work.y - monitor.y + MARGIN;
        this.columns = Math.max(1, Math.floor((work.width - 2 * MARGIN) / cellWidth));
        this.rows = Math.max(1, Math.floor((work.height - 2 * MARGIN) / cellHeight));
        // Spread leftover space evenly so the last column is not cramped.
        this.spacingX = this.columns > 1
            ? ((work.width - 2 * MARGIN) - this.columns * cellWidth) / (this.columns - 1) : 0;
        this.spacingY = this.rows > 1
            ? ((work.height - 2 * MARGIN) - this.rows * cellHeight) / (this.rows - 1) : 0;
        this.spacingX = Math.min(this.spacingX, cellWidth / 2);
        this.spacingY = Math.min(this.spacingY, cellHeight / 4);
        this.clear();
    }

    clear() {
        this._cells = Array.from({length: this.columns}, () => new Array(this.rows).fill(null));
    }

    /** Position of a cell, relative to this grid's actor. */
    cellPosition(col, row) {
        return [
            Math.round(this.originX + col * (this.cellWidth + this.spacingX)),
            Math.round(this.originY + row * (this.cellHeight + this.spacingY)),
        ];
    }

    /** Position of a cell in stage coordinates. */
    cellStagePosition(col, row) {
        const [x, y] = this.cellPosition(col, row);
        return [x + this.actor.x, y + this.actor.y];
    }

    /** Centre of a cell in stage coordinates (what positions are saved as). */
    cellStageCenter(col, row) {
        const [x, y] = this.cellStagePosition(col, row);
        return [Math.round(x + this.cellWidth / 2), Math.round(y + this.cellHeight / 2)];
    }

    containsStagePoint(x, y) {
        return x >= this.actor.x && x < this.actor.x + this.actor.width &&
            y >= this.actor.y && y < this.actor.y + this.actor.height;
    }

    /** The cell containing a stage point (clamped to the grid). */
    cellAt(stageX, stageY) {
        const x = stageX - this.actor.x - this.originX + this.spacingX / 2;
        const y = stageY - this.actor.y - this.originY + this.spacingY / 2;
        const col = Math.floor(x / (this.cellWidth + this.spacingX));
        const row = Math.floor(y / (this.cellHeight + this.spacingY));
        return [
            Math.min(Math.max(col, 0), this.columns - 1),
            Math.min(Math.max(row, 0), this.rows - 1),
        ];
    }

    itemAtCell(col, row) {
        return this._cells[col]?.[row] ?? null;
    }

    isFree(col, row) {
        return col >= 0 && row >= 0 && col < this.columns && row < this.rows &&
            this._cells[col][row] === null;
    }

    /** The free cell nearest to (col, row), or null if the grid is full. */
    nearestFree(col, row) {
        if (this.isFree(col, row))
            return [col, row];
        const maxRadius = Math.max(this.columns, this.rows);
        for (let r = 1; r <= maxRadius; r++) {
            let best = null;
            let bestDist = Infinity;
            for (let dc = -r; dc <= r; dc++) {
                for (let dr = -r; dr <= r; dr++) {
                    if (Math.max(Math.abs(dc), Math.abs(dr)) !== r)
                        continue;
                    const c = col + dc, w = row + dr;
                    if (!this.isFree(c, w))
                        continue;
                    const dist = dc * dc + dr * dr;
                    if (dist < bestDist) {
                        bestDist = dist;
                        best = [c, w];
                    }
                }
            }
            if (best)
                return best;
        }
        return null;
    }

    /** The first free cell, filling columns top to bottom, left to right. */
    firstFree() {
        for (let c = 0; c < this.columns; c++) {
            for (let r = 0; r < this.rows; r++) {
                if (this._cells[c][r] === null)
                    return [c, r];
            }
        }
        return null;
    }

    place(item, col, row) {
        this.release(item);
        this._cells[col][row] = item;
        item.grid = this;
        item.cell = [col, row];
        if (item.actor.get_parent() !== this.actor) {
            item.actor.get_parent()?.remove_child(item.actor);
            this.actor.add_child(item.actor);
        }
        const [x, y] = this.cellPosition(col, row);
        item.actor.set_position(x, y);
        item.actor.translation_x = 0;
        item.actor.translation_y = 0;
    }

    release(item) {
        if (item.grid !== this || !item.cell)
            return;
        const [c, r] = item.cell;
        if (this._cells[c]?.[r] === item)
            this._cells[c][r] = null;
        item.grid = null;
        item.cell = null;
    }

    destroy() {
        this.actor._sdiGrid = null;
        this.actor.destroy();
    }
}
