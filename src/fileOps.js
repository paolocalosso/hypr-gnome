// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 Paolo Calosso
// File operations used by the desktop: open, open with, trash, delete,
// rename, new folder, clipboard, terminal, file manager integration.
//
// Everything is asynchronous: nothing here may block the Shell's main loop.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

const COPIED_FILES = 'x-special/gnome-copied-files';
const URI_LIST = 'text/uri-list';

function launchContext() {
    return global.create_app_launch_context(0, -1);
}

function logError(what, e) {
    console.error(`[Shell Desktop Icons] ${what}: ${e?.message ?? e}`);
}

/** Open each file with its default application. */
export function openFiles(files) {
    for (const file of files) {
        Gio.AppInfo.launch_default_for_uri_async(file.get_uri(), launchContext(),
            null, (_o, res) => {
                try {
                    Gio.AppInfo.launch_default_for_uri_finish(res);
                } catch (e) {
                    logError(`open ${file.get_uri()}`, e);
                }
            });
    }
}

/** Open the files with a given application. */
export function openWith(appInfo, files) {
    try {
        if (appInfo.supports_uris())
            appInfo.launch_uris(files.map(f => f.get_uri()), launchContext());
        else
            appInfo.launch(files, launchContext());
    } catch (e) {
        logError(`open with ${appInfo.get_id()}`, e);
    }
}

/** Launch a trusted .desktop launcher. */
export function launchDesktopFile(file) {
    try {
        const app = Gio.DesktopAppInfo.new_from_filename(file.get_path());
        app?.launch([], launchContext());
    } catch (e) {
        logError(`launch ${file.get_path()}`, e);
    }
}

/** Mark a .desktop launcher as trusted and executable (like Nautilus/DING). */
export function allowLaunching(file, allow) {
    file.query_info_async('unix::mode', Gio.FileQueryInfoFlags.NONE,
        GLib.PRIORITY_DEFAULT, null, (_f, res) => {
            try {
                const info = file.query_info_finish(res);
                let mode = info.get_attribute_uint32('unix::mode');
                mode = allow ? mode | 0o111 : mode & ~0o111;
                const out = new Gio.FileInfo();
                out.set_attribute_string('metadata::trusted', allow ? 'true' : 'false');
                out.set_attribute_uint32('unix::mode', mode);
                file.set_attributes_async(out, Gio.FileQueryInfoFlags.NONE,
                    GLib.PRIORITY_DEFAULT, null, (_f2, res2) => {
                        try {
                            file.set_attributes_finish(res2);
                        } catch (e) {
                            logError('allow launching', e);
                        }
                    });
            } catch (e) {
                logError('allow launching', e);
            }
        });
}

export function trashFiles(files) {
    for (const file of files) {
        file.trash_async(GLib.PRIORITY_DEFAULT, null, (_f, res) => {
            try {
                file.trash_finish(res);
            } catch (e) {
                logError(`trash ${file.get_uri()}`, e);
            }
        });
    }
}

/** Delete local files and folders permanently (rm -rf on their paths). */
export function deleteFiles(files) {
    const paths = files.map(f => f.get_path()).filter(p => p);
    if (paths.length === 0)
        return;
    spawn(['rm', '-rf', '--', ...paths]);
}

export function emptyTrash() {
    const trash = Gio.File.new_for_uri('trash:///');
    trash.enumerate_children_async('standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
        GLib.PRIORITY_DEFAULT, null, (_t, res) => {
            let enumerator;
            try {
                enumerator = trash.enumerate_children_finish(res);
            } catch (e) {
                logError('empty trash', e);
                return;
            }
            const next = () => {
                enumerator.next_files_async(50, GLib.PRIORITY_DEFAULT, null, (_e, r) => {
                    let infos;
                    try {
                        infos = enumerator.next_files_finish(r);
                    } catch (e) {
                        logError('empty trash', e);
                        return;
                    }
                    if (infos.length === 0) {
                        enumerator.close_async(GLib.PRIORITY_DEFAULT, null, null);
                        return;
                    }
                    for (const info of infos) {
                        const child = enumerator.get_child(info);
                        child.delete_async(GLib.PRIORITY_DEFAULT, null, (_c, r2) => {
                            try {
                                child.delete_finish(r2);
                            } catch (e) {
                                logError(`empty trash ${info.get_name()}`, e);
                            }
                        });
                    }
                    next();
                });
            };
            next();
        });
}

export function renameFile(file, newName, onDone) {
    file.set_display_name_async(newName, GLib.PRIORITY_DEFAULT, null, (_f, res) => {
        try {
            const renamed = file.set_display_name_finish(res);
            onDone?.(renamed);
        } catch (e) {
            logError(`rename ${file.get_uri()}`, e);
        }
    });
}

export function makeDirectory(file) {
    file.make_directory_async(GLib.PRIORITY_DEFAULT, null, (_f, res) => {
        try {
            file.make_directory_finish(res);
        } catch (e) {
            logError(`new folder ${file.get_path()}`, e);
        }
    });
}

/** A child of dir called name, or "name (2)", "name (3)"… if it exists. */
export function uniqueChild(dir, name) {
    let candidate = dir.get_child(name);
    if (!candidate.query_exists(null))
        return candidate;
    const dot = name.lastIndexOf('.');
    const hasExt = dot > 0 && !name.startsWith('.');
    const base = hasExt ? name.slice(0, dot) : name;
    const ext = hasExt ? name.slice(dot) : '';
    for (let n = 2; ; n++) {
        candidate = dir.get_child(`${base} (${n})${ext}`);
        if (!candidate.query_exists(null))
            return candidate;
    }
}

/** Put files on the clipboard the way Nautilus does, for copy or cut. */
export function setClipboardFiles(files, cut) {
    const text = `${cut ? 'cut' : 'copy'}\n${files.map(f => f.get_uri()).join('\n')}`;
    const bytes = new GLib.Bytes(new TextEncoder().encode(text));
    St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD, COPIED_FILES, bytes);
}

/**
 * Read files from the clipboard. Calls back with {cut, files}, or null when
 * the clipboard holds no files.
 */
export function getClipboardFiles(callback) {
    const clipboard = St.Clipboard.get_default();
    clipboard.get_content(St.ClipboardType.CLIPBOARD, COPIED_FILES, (_c, bytes) => {
        const text = decode(bytes);
        if (text) {
            const lines = text.split('\n').map(l => l.trim()).filter(l => l);
            const op = lines.shift();
            if (op === 'copy' || op === 'cut') {
                callback({cut: op === 'cut', files: lines.map(u => Gio.File.new_for_uri(u))});
                return;
            }
        }
        clipboard.get_content(St.ClipboardType.CLIPBOARD, URI_LIST, (_c2, bytes2) => {
            const list = decode(bytes2);
            const uris = list ? list.split(/\r?\n/).map(l => l.trim())
                .filter(l => l && !l.startsWith('#')) : [];
            callback(uris.length ? {cut: false, files: uris.map(u => Gio.File.new_for_uri(u))} : null);
        });
    });
}

function decode(bytes) {
    if (!bytes)
        return null;
    const data = bytes.get_data ? bytes.get_data() : bytes.toArray?.();
    if (!data || data.length === 0)
        return null;
    return new TextDecoder().decode(data);
}

/**
 * Copy or move files into dir, never overwriting: a clash gets a "(2)"
 * suffix. Returns the destination files.
 */
export function pasteFiles(files, dir, cut) {
    const dests = [];
    for (const src of files) {
        // Cut and paste into the same folder: nothing to do. (Copy into the
        // same folder duplicates the file under a "(2)" name.)
        if (cut && src.has_parent(dir))
            continue;
        const dest = uniqueChild(dir, src.get_basename());
        dests.push(dest);
        const srcPath = src.get_path();
        if (srcPath) {
            spawn(cut ? ['mv', '-n', '--', srcPath, dest.get_path()]
                : ['cp', '-a', '--', srcPath, dest.get_path()]);
        } else {
            const flags = Gio.FileCopyFlags.ALL_METADATA;
            const done = (_s, res) => {
                try {
                    if (cut)
                        src.move_finish(res);
                    else
                        src.copy_finish(res);
                } catch (e) {
                    logError(`paste ${src.get_uri()}`, e);
                }
            };
            if (cut)
                src.move_async(dest, flags, GLib.PRIORITY_DEFAULT, null, null, done);
            else
                src.copy_async(dest, flags, GLib.PRIORITY_DEFAULT, null, null, done);
        }
    }
    return dests;
}

/** Move files into a folder (drop onto a folder icon). */
export function moveInto(files, dir) {
    return pasteFiles(files.filter(f => !f.equal(dir)), dir, true);
}

// Tabby gets its own menu label; the rest are generic fallbacks.
const TABBY_PATHS = ['tabby', '/opt/Tabby/tabby'];

function tabbyPath() {
    for (const p of TABBY_PATHS) {
        const found = p.startsWith('/')
            ? (GLib.file_test(p, GLib.FileTest.IS_EXECUTABLE) ? p : null)
            : GLib.find_program_in_path(p);
        if (found)
            return found;
    }
    return null;
}

/** Whether the "Open in …" entry will launch Tabby. */
export function hasTabby() {
    return tabbyPath() !== null;
}

const TERMINALS = [
    ['xdg-terminal-exec'],
    ['ptyxis', '--new-window'],
    ['kgx'],
    ['gnome-terminal'],
    ['kitty'],
    ['x-terminal-emulator'],
];

export function openTerminal(dir) {
    const path = dir.get_path();
    if (!path)
        return;
    const tabby = tabbyPath();
    if (tabby) {
        spawn([tabby, 'open', path], path);
        return;
    }
    for (const argv of TERMINALS) {
        if (GLib.find_program_in_path(argv[0])) {
            spawn(argv, path);
            return;
        }
    }
    logError('open terminal', 'no terminal emulator found');
}

// org.freedesktop.FileManager1 is the only way to select a file or open a
// Properties dialog, but the name may belong to a file manager other than
// the user's default (Nautilus keeps it while running in the background).
// So D-Bus is used only when the process owning the name is the default
// app; otherwise folders are opened with the default app directly.
const FM1_NAME = 'org.freedesktop.FileManager1';
const FM1_PATH = '/org/freedesktop/FileManager1';

// Default apps whose D-Bus service may be started on demand (name unowned).
const FILEMANAGER1_APPS = new Set([
    'org.gnome.Nautilus.desktop', 'nautilus.desktop', 'nemo.desktop',
    'thunar.desktop', 'org.xfce.Thunar.desktop', 'caja.desktop',
    'org.kde.dolphin.desktop', 'millnautilus.desktop', 'org.paolo.Millnautilus.desktop',
]);

/** The user's default app for folders, or null. */
export function defaultFileManager() {
    try {
        return Gio.AppInfo.get_default_for_type('inode/directory', false);
    } catch (e) {
        return null;
    }
}

/** Display name for "Show in …" menu entries. */
export function fileManagerName() {
    return defaultFileManager()?.get_display_name() ?? null;
}

function busCall(method, params, type, callback) {
    Gio.DBus.session.call('org.freedesktop.DBus', '/org/freedesktop/DBus',
        'org.freedesktop.DBus', method, params, new GLib.VariantType(type),
        Gio.DBusCallFlags.NONE, 2000, null, (conn, res) => {
            let value = null;
            try {
                value = conn.call_finish(res).deepUnpack()[0];
            } catch (e) {
                value = null;
            }
            callback(value);
        });
}

// Program names in a command line, without field codes and options:
// "python3 /x/millnautilus.py %U" -> ["python3", "millnautilus.py"].
function programTokens(argv) {
    return argv.filter(a => a && !a.startsWith('-') && !a.startsWith('%'))
        .map(a => GLib.path_get_basename(a));
}

/** Calls back with true when FileManager1 calls will reach the default app. */
function fm1ReachesDefault(app, callback) {
    if (!app) {
        callback(true);
        return;
    }
    busCall('GetNameOwner', new GLib.Variant('(s)', [FM1_NAME]), '(s)', owner => {
        if (!owner) {
            // Nobody owns it yet: D-Bus activation will start a service.
            callback(FILEMANAGER1_APPS.has(app.get_id()));
            return;
        }
        busCall('GetConnectionUnixProcessID', new GLib.Variant('(s)', [owner]), '(u)', pid => {
            if (!pid) {
                callback(false);
                return;
            }
            Gio.File.new_for_path(`/proc/${pid}/cmdline`).load_contents_async(null, (f, res) => {
                let ownerArgv = [];
                try {
                    const [, bytes] = f.load_contents_finish(res);
                    ownerArgv = new TextDecoder().decode(bytes).split('\0');
                } catch (e) {
                    callback(false);
                    return;
                }
                let appArgv = [];
                try {
                    appArgv = GLib.shell_parse_argv(app.get_commandline() ?? '')[1];
                } catch (e) {
                    appArgv = [];
                }
                const have = new Set(programTokens(ownerArgv));
                const want = programTokens(appArgv);
                callback(want.length > 0 && want.every(t => have.has(t)));
            });
        });
    });
}

// An activation token lets the file manager raise its window on Wayland.
function startupId(app) {
    try {
        return launchContext().get_startup_notify_id(app, []) ?? '';
    } catch (e) {
        return '';
    }
}

function launchFolders(app, dirs) {
    const uris = [...new Set(dirs.map(d => d.get_uri()))];
    try {
        if (app)
            app.launch_uris(uris, launchContext());
        else
            uris.forEach(u => Gio.AppInfo.launch_default_for_uri(u, launchContext()));
    } catch (e) {
        logError('open folder', e);
    }
}

function fileManagerCall(method, uris, app, onError = null) {
    Gio.DBus.session.call(FM1_NAME, FM1_PATH, FM1_NAME, method,
        new GLib.Variant('(ass)', [uris, startupId(app)]),
        null, Gio.DBusCallFlags.NONE, -1, null, (conn, res) => {
            try {
                conn.call_finish(res);
            } catch (e) {
                logError(method, e);
                onError?.();
            }
        });
}

/** Show files in the file manager, selected when it supports FileManager1. */
export function showInFiles(files) {
    const app = defaultFileManager();
    const parents = files.map(f => f.get_parent()).filter(d => d);
    fm1ReachesDefault(app, ok => {
        if (ok)
            fileManagerCall('ShowItems', files.map(f => f.get_uri()), app, () => launchFolders(app, parents));
        else
            launchFolders(app, parents);
    });
}

export function showFolder(dir) {
    const app = defaultFileManager();
    fm1ReachesDefault(app, ok => {
        if (ok)
            fileManagerCall('ShowFolders', [dir.get_uri()], app, () => launchFolders(app, [dir]));
        else
            launchFolders(app, [dir]);
    });
}

/** Properties dialog: only FileManager1 offers one. */
export function showProperties(files) {
    fileManagerCall('ShowItemProperties', files.map(f => f.get_uri()), defaultFileManager());
}

function spawn(argv, cwd = null) {
    try {
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        if (cwd)
            launcher.set_cwd(cwd);
        const proc = launcher.spawnv(argv);
        proc.wait_check_async(null, (_p, res) => {
            try {
                proc.wait_check_finish(res);
            } catch (e) {
                logError(argv.join(' '), e);
            }
        });
    } catch (e) {
        logError(argv.join(' '), e);
    }
}
