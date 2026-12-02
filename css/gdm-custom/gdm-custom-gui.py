#!/usr/bin/env python3
# gdm-custom-gui.py — GTK4/Adwaita front-end for gdm-custom.sh
#
# Runs as your user; applies changes by invoking gdm-custom.sh through pkexec
# (graphical password prompt). Requires: python3-gi, gir1.2-gtk-4.0, gir1.2-adw-1.
#
# Exposes every option gdm-custom.sh accepts, except the terminal-only ones
# (--pick-accent, --picker/--no-picker, --help, --version), which have no
# meaning in a graphical front-end.
#
# Run: python3 gdm-custom-gui.py
#
import os
import re
import sys
import threading
import subprocess

import gi
gi.require_version("Gtk", "4.0")
gi.require_version("Adw", "1")
from gi.repository import Gtk, Adw, GLib, Gio, Gdk  # noqa: E402

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(SCRIPT_DIR, "gdm-custom.sh")

SIZE_MODES = ["zoom", "cover", "scaled", "spanned", "centered"]
ACCENT_SOURCES = ["Dominant color of the background", "GNOME accent color", "Custom color"]
ACCENT_FROM_BG, ACCENT_GNOME, ACCENT_CUSTOM = 0, 1, 2

# "WxH+X+Y" repeated, comma separated — same grammar the script parses.
MONITORS_RE = re.compile(r"^\d+x\d+\+\d+\+\d+(,\d+x\d+\+\d+\+\d+)*$")


class Win(Adw.ApplicationWindow):
    def __init__(self, app):
        super().__init__(application=app, title="GDM Custom")
        self.set_default_size(620, 820)

        toolbar = Adw.ToolbarView()
        toolbar.add_top_bar(Adw.HeaderBar())

        self.toast = Adw.ToastOverlay()
        page = Adw.PreferencesPage()
        self.toast.set_child(page)
        toolbar.set_content(self.toast)
        self.set_content(toolbar)

        # ── Appearance ────────────────────────────────────────────────
        g1 = Adw.PreferencesGroup(title="Appearance")
        page.add(g1)

        self.bg_path = ""
        self.bg_row = Adw.ActionRow(title="Background image", subtitle="(none selected)")
        self.bg_row.add_suffix(self._btn("Choose…", self._pick_background))
        g1.add(self.bg_row)

        self.font_row = Adw.EntryRow(title='Font ("Family Size")')
        g1.add(self.font_row)

        self.fontsrc_path = ""
        self.fontsrc_row = Adw.ActionRow(title="Font file or folder to install",
                                         subtitle="(optional)")
        self.fontsrc_row.add_suffix(self._btn("File…", self._pick_fontsrc_file))
        self.fontsrc_row.add_suffix(self._btn("Folder…", self._pick_fontsrc_dir))
        g1.add(self.fontsrc_row)

        # Both accept a theme NAME in /usr/share/icons or a PATH to install.
        self.icon_row = Adw.EntryRow(title="Icon theme (name or folder to install)")
        self.icon_row.add_suffix(self._btn("Folder…",
                                           lambda b: self._pick_into(self.icon_row,
                                                                     "Select icon theme folder")))
        g1.add(self.icon_row)

        self.cursor_row = Adw.EntryRow(title="Cursor theme (name or folder to install)")
        self.cursor_row.add_suffix(self._btn("Folder…",
                                             lambda b: self._pick_into(self.cursor_row,
                                                                       "Select cursor theme folder")))
        g1.add(self.cursor_row)

        # ── Background options ────────────────────────────────────────
        g2 = Adw.PreferencesGroup(title="Background options")
        page.add(g2)

        self.multi_row = Adw.SwitchRow(title="Repeat on every monitor",
                                       subtitle="Composite per-monitor, forces 'spanned'")
        self.multi_row.connect("notify::active", self._sync_multi)
        g2.add(self.multi_row)

        self.monitors_row = Adw.EntryRow(title='Manual monitor layout ("WxH+X+Y,…")')
        self.monitors_row.set_tooltip_text(
            "Leave empty to auto-detect from monitors.xml. "
            "Setting a value implies 'repeat on every monitor'.")
        self.monitors_row.connect("changed", self._sync_multi)
        g2.add(self.monitors_row)

        self.size_row = Adw.ComboRow(title="Fit mode",
                                     model=Gtk.StringList.new(SIZE_MODES))
        g2.add(self.size_row)

        self.blur_row = self._spin("Blur radius", 0, 40, 1, 12)
        g2.add(self.blur_row)
        self.bright_row = self._spin("Brightness %", 10, 200, 1, 95)
        g2.add(self.bright_row)

        # ── Greeter elements ──────────────────────────────────────────
        g3 = Adw.PreferencesGroup(
            title="Greeter elements",
            description="These require patching the GNOME Shell theme.")
        page.add(g3)

        self.flatten_row = Adw.SwitchRow(title="Flatten grey element backgrounds",
                                         subtitle="Turning this off disables everything below",
                                         active=True)
        self.flatten_row.connect("notify::active", self._sync_flatten)
        g3.add(self.flatten_row)

        self.opacity_row = self._spin("Element opacity", 0.0, 1.0, 0.05, 0.20, digits=2)
        g3.add(self.opacity_row)

        self.ring_row = Adw.SwitchRow(title="Remove accent focus ring", active=True)
        g3.add(self.ring_row)

        self.radius_row = Adw.EntryRow(title="Corner radius (empty = theme default)")
        self.radius_row.set_text("9999px")
        g3.add(self.radius_row)

        self.user_transparent_row = Adw.SwitchRow(
            title="Transparent user selector",
            subtitle="Ignores the opacity above for the username only", active=False)
        g3.add(self.user_transparent_row)

        self.user_hover_row = Adw.SwitchRow(
            title="Animated accent border on username hover", active=True)
        g3.add(self.user_hover_row)

        self.not_listed_row = Adw.SwitchRow(title='Hide the "Not listed?" button', active=True)
        g3.add(self.not_listed_row)

        self.submit_row = Adw.SwitchRow(
            title="Hide the submit arrow in the password field",
            subtitle="GNOME 51+, Enter still logs in", active=True)
        g3.add(self.submit_row)

        self.effects_row = Adw.SwitchRow(
            title="Hover / selected accent effects", active=True)
        g3.add(self.effects_row)

        # ── Accent color ──────────────────────────────────────────────
        g5 = Adw.PreferencesGroup(title="Accent color",
                                  description="Used by the borders and hover effects.")
        page.add(g5)

        self.accent_row = Adw.ComboRow(title="Source",
                                       model=Gtk.StringList.new(ACCENT_SOURCES))
        self.accent_row.set_selected(ACCENT_FROM_BG)
        self.accent_row.connect("notify::selected", self._sync_accent)
        g5.add(self.accent_row)

        self.color_row = Adw.ActionRow(title="Custom color")
        self.color_btn = self._make_color_button()
        self.color_row.add_suffix(self.color_btn)
        g5.add(self.color_row)

        # ── Actions ───────────────────────────────────────────────────
        g4 = Adw.PreferencesGroup()
        page.add(g4)
        box = Gtk.Box(spacing=12, halign=Gtk.Align.CENTER, margin_top=8)
        self.apply_btn = Gtk.Button(label="Apply")
        self.apply_btn.add_css_class("suggested-action")
        self.apply_btn.connect("clicked", self._apply)
        self.reset_btn = Gtk.Button(label="Reset to default")
        self.reset_btn.add_css_class("destructive-action")
        self.reset_btn.connect("clicked", self._reset)
        box.append(self.apply_btn)
        box.append(self.reset_btn)
        g4.add(box)

        # ── Output log ────────────────────────────────────────────────
        g6 = Adw.PreferencesGroup()
        page.add(g6)
        self.log_expander = Adw.ExpanderRow(title="Output log")
        self.log_view = Gtk.TextView(editable=False, monospace=True,
                                     wrap_mode=Gtk.WrapMode.WORD_CHAR,
                                     top_margin=6, bottom_margin=6,
                                     left_margin=6, right_margin=6)
        scroller = Gtk.ScrolledWindow(min_content_height=220, vexpand=True)
        scroller.set_policy(Gtk.PolicyType.AUTOMATIC, Gtk.PolicyType.AUTOMATIC)
        scroller.set_child(self.log_view)
        self.log_expander.add_row(scroller)
        g6.add(self.log_expander)

        self._sync_multi()
        self._sync_flatten()
        self._sync_accent()

    # ── helpers ───────────────────────────────────────────────────────
    def _btn(self, label, callback):
        b = Gtk.Button(label=label, valign=Gtk.Align.CENTER)
        b.connect("clicked", callback)
        return b

    def _spin(self, title, lo, hi, step, val, digits=0):
        row = Adw.SpinRow(title=title,
                          adjustment=Gtk.Adjustment(lower=lo, upper=hi,
                                                    step_increment=step, value=val))
        row.set_digits(digits)
        return row

    def _make_color_button(self):
        rgba = Gdk.RGBA()
        rgba.parse("#7aa2f7")
        # Gtk.ColorDialogButton needs GTK 4.10+; fall back to the deprecated one.
        if hasattr(Gtk, "ColorDialogButton"):
            btn = Gtk.ColorDialogButton(dialog=Gtk.ColorDialog(with_alpha=False),
                                        valign=Gtk.Align.CENTER)
            btn.set_rgba(rgba)
        else:
            btn = Gtk.ColorButton(rgba=rgba, use_alpha=False, valign=Gtk.Align.CENTER)
        return btn

    def _accent_hex(self):
        c = self.color_btn.get_rgba()
        return "#%02x%02x%02x" % (round(c.red * 255), round(c.green * 255), round(c.blue * 255))

    # ── sensitivity wiring ────────────────────────────────────────────
    def _sync_multi(self, *_a):
        # A manual layout implies multi-monitor, and multi-monitor forces 'spanned'.
        manual = bool(self.monitors_row.get_text().strip())
        self.size_row.set_sensitive(not (manual or self.multi_row.get_active()))

    def _sync_flatten(self, *_a):
        on = self.flatten_row.get_active()
        for row in (self.opacity_row, self.ring_row, self.radius_row,
                    self.user_transparent_row, self.user_hover_row,
                    self.not_listed_row, self.submit_row, self.effects_row):
            row.set_sensitive(on)

    def _sync_accent(self, *_a):
        self.color_row.set_sensitive(self.accent_row.get_selected() == ACCENT_CUSTOM)

    # ── file pickers ──────────────────────────────────────────────────
    def _pick_background(self, _btn):
        dialog = Gtk.FileDialog(title="Select background image")
        dialog.open(self, None, self._on_bg)

    def _on_bg(self, dialog, result):
        try:
            f = dialog.open_finish(result)
        except GLib.Error:
            return
        self.bg_path = f.get_path()
        self.bg_row.set_subtitle(self.bg_path)

    def _pick_fontsrc_file(self, _btn):
        dialog = Gtk.FileDialog(title="Select font file")
        dialog.open(self, None, self._on_fontsrc_file)

    def _on_fontsrc_file(self, dialog, result):
        try:
            f = dialog.open_finish(result)
        except GLib.Error:
            return
        self.fontsrc_path = f.get_path()
        self.fontsrc_row.set_subtitle(self.fontsrc_path)

    def _pick_fontsrc_dir(self, _btn):
        dialog = Gtk.FileDialog(title="Select font folder")
        dialog.select_folder(self, None, self._on_fontsrc_dir)

    def _on_fontsrc_dir(self, dialog, result):
        try:
            f = dialog.select_folder_finish(result)
        except GLib.Error:
            return
        self.fontsrc_path = f.get_path()
        self.fontsrc_row.set_subtitle(self.fontsrc_path)

    def _pick_into(self, entry_row, title):
        """Select a folder and drop its path into an EntryRow."""
        dialog = Gtk.FileDialog(title=title)

        def done(dlg, result):
            try:
                f = dlg.select_folder_finish(result)
            except GLib.Error:
                return
            entry_row.set_text(f.get_path())

        dialog.select_folder(self, None, done)

    # ── output ────────────────────────────────────────────────────────
    def _notify(self, text):
        self.toast.add_toast(Adw.Toast(title=text))

    def _set_log(self, text):
        self.log_view.get_buffer().set_text(text or "(no output)")

    def _set_busy(self, busy):
        self.apply_btn.set_sensitive(not busy)
        self.reset_btn.set_sensitive(not busy)

    # ── command building ──────────────────────────────────────────────
    def _build_args(self):
        if not self.bg_path:
            self._notify("Pick a background image first.")
            return None

        monitors = self.monitors_row.get_text().strip()
        if monitors and not MONITORS_RE.match(monitors):
            self._notify('Invalid monitor layout — expected "WxH+X+Y,WxH+X+Y".')
            return None

        args = ["-b", self.bg_path, "-y"]

        font = self.font_row.get_text().strip()
        if font:
            args += ["--font", font]
        if self.fontsrc_path:
            args += ["--font-src", self.fontsrc_path]
        icon = self.icon_row.get_text().strip()
        if icon:
            args += ["-i", icon]
        cursor = self.cursor_row.get_text().strip()
        if cursor:
            args += ["-c", cursor]

        args += ["--blur", str(int(self.blur_row.get_value()))]
        args += ["--brightness", str(int(self.bright_row.get_value()))]

        if monitors:
            args += ["--monitors", monitors]
        elif self.multi_row.get_active():
            args += ["--multi-monitor"]
        else:
            args += ["--size", SIZE_MODES[self.size_row.get_selected()]]

        # Accent applies to the borders/effects, which only exist when the
        # shell theme is patched — but the flag is harmless either way.
        accent = self.accent_row.get_selected()
        if accent == ACCENT_CUSTOM:
            args += ["--accent", self._accent_hex()]
        elif accent == ACCENT_FROM_BG:
            args += ["--accent-from-bg"]
        else:
            args += ["--no-accent-from-bg"]

        if not self.flatten_row.get_active():
            args += ["--no-shell-patch"]
            return args

        args += ["--opacity", f"{self.opacity_row.get_value():.2f}"]
        if not self.ring_row.get_active():
            args += ["--keep-accent-ring"]
        radius = self.radius_row.get_text().strip()
        args += ["--radius", radius if radius else "none"]
        if self.user_transparent_row.get_active():
            args += ["--user-transparent"]
        if not self.user_hover_row.get_active():
            args += ["--no-user-hover-border"]
        if not self.not_listed_row.get_active():
            args += ["--show-not-listed"]
        if not self.submit_row.get_active():
            args += ["--show-submit-button"]
        if not self.effects_row.get_active():
            args += ["--no-element-effects"]
        return args

    # ── actions ───────────────────────────────────────────────────────
    def _apply(self, _btn):
        args = self._build_args()
        if args is None:
            return
        self._run(["pkexec", SCRIPT] + args, "Applied. Restart GDM to see it.")

    def _reset(self, _btn):
        self._run(["pkexec", SCRIPT, "--reset"], "Reset to default. Restart GDM.")

    def _run(self, cmd, ok_msg):
        self._notify("Running… (enter your password in the prompt)")
        self._set_busy(True)

        def worker():
            try:
                p = subprocess.run(cmd, capture_output=True, text=True)
                out = (p.stdout or "") + (("\n" + p.stderr) if p.stderr else "")
                if p.returncode == 0:
                    msg = ok_msg
                else:
                    tail = out.strip().splitlines()
                    msg = tail[-1] if tail else f"Failed (exit {p.returncode})."
            except Exception as e:  # noqa: BLE001
                out, msg = str(e), f"Error: {e}"
            GLib.idle_add(self._finish, out, msg)

        threading.Thread(target=worker, daemon=True).start()

    def _finish(self, output, msg):
        self._set_busy(False)
        self._set_log(output)
        self._notify(msg)
        return GLib.SOURCE_REMOVE


class App(Adw.Application):
    def __init__(self):
        super().__init__(application_id="io.github.paolocalosso.GdmCustom",
                         flags=Gio.ApplicationFlags.DEFAULT_FLAGS)

    def do_activate(self):
        if not os.path.isfile(SCRIPT):
            print(f"gdm-custom.sh not found next to GUI: {SCRIPT}", file=sys.stderr)
        Win(self).present()


if __name__ == "__main__":
    sys.exit(App().run(sys.argv))
