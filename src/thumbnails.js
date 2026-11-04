// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 Paolo Calosso
// Thumbnail lookup and generation through GnomeDesktop's thumbnail factory
// (the same cache Nautilus uses, ~/.cache/thumbnails). Generation runs the
// external thumbnailers asynchronously, one file at a time, so the Shell
// never blocks on a large image or PDF.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

let GnomeDesktop = null;
try {
    GnomeDesktop = (await import('gi://GnomeDesktop?version=4.0')).default;
} catch (e) {
    console.warn(`[Shell Desktop Icons] thumbnails disabled: ${e.message}`);
}

export class Thumbnailer {
    constructor() {
        this._factory = null;
        this._queue = [];
        this._busy = false;
        this._destroyed = false;
        this._idleId = 0;
        try {
            if (GnomeDesktop?.DesktopThumbnailFactory) {
                this._factory = GnomeDesktop.DesktopThumbnailFactory.new(
                    GnomeDesktop.DesktopThumbnailSize.LARGE);
            }
        } catch (e) {
            console.warn(`[Shell Desktop Icons] thumbnails disabled: ${e.message}`);
        }
    }

    /**
     * Thumbnail for a file as a Gio.FileIcon, or null. If none exists yet
     * and the file can be thumbnailed, one is generated in the background
     * and onReady(icon) is called when it is there.
     */
    lookup(file, info, onReady) {
        const path = info.get_attribute_byte_string('thumbnail::path');
        if (path && info.get_attribute_boolean('thumbnail::is-valid'))
            return Gio.FileIcon.new(Gio.File.new_for_path(path));

        if (!this._factory || info.get_attribute_boolean('thumbnail::failed'))
            return null;

        const uri = file.get_uri();
        const mime = info.get_content_type() ? Gio.content_type_get_mime_type(info.get_content_type()) : null;
        const mtime = info.get_modification_date_time()?.to_unix() ?? 0;
        if (!mime)
            return null;

        try {
            const existing = this._factory.lookup(uri, mtime);
            if (existing)
                return Gio.FileIcon.new(Gio.File.new_for_path(existing));
            if (!this._factory.can_thumbnail(uri, mime, mtime) ||
                this._factory.has_valid_failed_thumbnail(uri, mtime))
                return null;
        } catch (e) {
            return null;
        }

        this._queue.push({uri, mime, mtime, onReady});
        this._next();
        return null;
    }

    _next() {
        if (this._busy || this._destroyed || this._queue.length === 0)
            return;
        this._busy = true;
        const job = this._queue.shift();
        const finish = () => {
            this._busy = false;
            // Let the main loop breathe between thumbnails.
            if (this._destroyed)
                return;
            this._idleId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
                this._idleId = 0;
                this._next();
                return GLib.SOURCE_REMOVE;
            });
        };

        this._factory.generate_thumbnail_async(job.uri, job.mime, null, (_f, res) => {
            let pixbuf = null;
            try {
                pixbuf = this._factory.generate_thumbnail_finish(res);
            } catch (e) {
                pixbuf = null;
            }
            if (this._destroyed)
                return;
            if (!pixbuf) {
                this._factory.create_failed_thumbnail_async(job.uri, job.mtime, null, (_f3, res3) => {
                    try {
                        this._factory.create_failed_thumbnail_finish(res3);
                    } catch (e) {
                        // Nothing to record.
                    }
                    finish();
                });
                return;
            }
            this._factory.save_thumbnail_async(pixbuf, job.uri, job.mtime, null, (_f2, res2) => {
                try {
                    this._factory.save_thumbnail_finish(res2);
                    const path = this._factory.lookup(job.uri, job.mtime);
                    if (path && !this._destroyed)
                        job.onReady(Gio.FileIcon.new(Gio.File.new_for_path(path)));
                } catch (e) {
                    // Leave the generic icon.
                }
                finish();
            });
        });
    }

    destroy() {
        this._destroyed = true;
        this._queue = [];
        if (this._idleId) {
            GLib.source_remove(this._idleId);
            this._idleId = 0;
        }
        this._factory = null;
    }
}
