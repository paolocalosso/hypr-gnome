// Compatibility helpers for Meta.Window maximize APIs across GNOME Shell
// versions.
//
// GNOME Shell 51 (Mutter 51) removed Meta.Window.get_maximized() in favour of
// get_maximize_flags(), and maximize()/unmaximize() no longer take a flags
// argument: a single axis goes through set_maximize_flags() /
// set_unmaximize_flags(). Calling get_maximized() on 51 threw
// "window.get_maximized is not a function".
import Meta from 'gi://Meta';

// set_maximize_flags() appeared together with the argument-less maximize().
const NEW_API = typeof Meta.Window.prototype.set_maximize_flags === 'function';

/**
 * @param {Meta.Window} win
 * @returns {Meta.MaximizeFlags} the axes the window is maximized on (0 = none)
 */
export function getMaximizeFlags(win) {
    if (typeof win.get_maximize_flags === 'function')
        return win.get_maximize_flags();
    return win.get_maximized();
}

/**
 * @param {Meta.Window} win
 * @param {Meta.MaximizeFlags} [flags] - defaults to BOTH
 */
export function maximizeWindow(win, flags = Meta.MaximizeFlags.BOTH) {
    if (!NEW_API)
        win.maximize(flags);
    else if (flags === Meta.MaximizeFlags.BOTH)
        win.maximize();
    else
        win.set_maximize_flags(flags);
}

/**
 * @param {Meta.Window} win
 * @param {Meta.MaximizeFlags} [flags] - defaults to BOTH
 */
export function unmaximizeWindow(win, flags = Meta.MaximizeFlags.BOTH) {
    if (!NEW_API)
        win.unmaximize(flags);
    else if (flags === Meta.MaximizeFlags.BOTH)
        win.unmaximize();
    else
        win.set_unmaximize_flags(flags);
}
