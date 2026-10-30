// Compatibility helpers for St across GNOME Shell versions.
//
// St.BoxLayout gained the `orientation` property in GNOME Shell 48, which
// deprecated `vertical`; GNOME Shell 51 removed `vertical` entirely, so
// passing it to a constructor throws. boxOrientation() returns whichever
// of the two the running shell understands.
import Clutter from 'gi://Clutter';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';

const SHELL_MAJOR = parseInt(Config.PACKAGE_VERSION.split('.')[0], 10);

/**
 * @param {boolean} vertical - true for a vertical box, false for horizontal
 * @returns {object} constructor properties to spread into St.BoxLayout params
 */
export function boxOrientation(vertical) {
    if (SHELL_MAJOR >= 48) {
        return {
            orientation: vertical
                ? Clutter.Orientation.VERTICAL
                : Clutter.Orientation.HORIZONTAL,
        };
    }
    return {vertical};
}
