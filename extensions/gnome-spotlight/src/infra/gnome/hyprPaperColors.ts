import Gio from "gi://Gio";
import GLib from "gi://GLib";
import * as Main from "resource:///org/gnome/shell/ui/main.js";

import { pickWallpaperBorderColor } from "@domain/appearance/wallpaperBorderColor";

const HYPR_PAPER_UUID = "hypr-paper@oprtorino.net";
const HYPR_PAPER_SCHEMA = "org.gnome.shell.extensions.hypr-paper";
const COLORS_KEY = "monitor-colors";

const schemaDirectories = (): string[] => {
  const directories: string[] = [];
  const extension = Main.extensionManager.lookup(HYPR_PAPER_UUID) as { path?: string } | undefined;
  if (extension?.path) directories.push(GLib.build_filenamev([extension.path, "schemas"]));
  for (const base of [GLib.get_user_data_dir(), ...GLib.get_system_data_dirs()])
    directories.push(
      GLib.build_filenamev([base, "gnome-shell", "extensions", HYPR_PAPER_UUID, "schemas"]),
    );
  return directories;
};

const openSettings = (): Gio.Settings | null => {
  for (const directory of schemaDirectories()) {
    if (
      !GLib.file_test(GLib.build_filenamev([directory, "gschemas.compiled"]), GLib.FileTest.EXISTS)
    )
      continue;
    try {
      const source = Gio.SettingsSchemaSource.new_from_directory(
        directory,
        Gio.SettingsSchemaSource.get_default(),
        false,
      );
      const schema = source.lookup(HYPR_PAPER_SCHEMA, false);
      if (schema?.has_key(COLORS_KEY)) return new Gio.Settings({ settings_schema: schema });
    } catch {
      continue;
    }
  }
  return null;
};

export const currentMonitorWallpaperColor = (): string | null => {
  const settings = openSettings();
  if (!settings) return null;
  const monitors = Main.layoutManager.monitors;
  const monitor = monitors[global.display.get_current_monitor()];
  if (!monitor) return null;
  return pickWallpaperBorderColor(settings.get_string(COLORS_KEY), monitor, monitors);
};
