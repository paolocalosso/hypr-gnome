-- hypr-gnome su Omarchy: solo ciò che Omarchy non ha già.
-- Installato da hypr-gnome/omarchy/install.sh in ~/.config/hypr/hypr-gnome.lua e
-- caricato per ultimo da hyprland.lua. I gusti di questo PC vanno in
-- ~/.config/hypr/hypr-gnome-local.lua, che vince su tutto.

local paths = require("default.hypr.paths")

local function interruttore(nome)
  local f = io.open(paths.state_home .. "/omarchy/toggles/hypr/" .. nome .. ".lua", "r")
  if f then f:close() end
  return f ~= nil
end

-- "Appearance > Animations Off" e il disegno senza scheda grafica restano leggeri.
local leggero = interruttore("no-animations") or o.software_rendering_defaults()

-- ── Niente title bar ────────────────────────────────────────────────────────
-- Omarchy ne mette una a ogni finestra libera. Si sposta con Super + trascina,
-- si ridimensiona con Super + tasto destro.
if hl.plugin and hl.plugin.hyprbars then
  hl.config({ plugin = { hyprbars = { enabled = false } } })
end

-- ── Bordi, angoli, ombre, blur ──────────────────────────────────────────────
hl.config({
  general = {
    border_size = 2,
    snap = { enabled = true, respect_gaps = true },
  },
  decoration = { rounding = 18 },
})

if not leggero then
  hl.config({
    decoration = {
      shadow = {
        enabled = true,
        range = 30,
        render_power = 3,
        offset = { 0, 6 },
        color = "rgba(00000080)",
        color_inactive = "rgba(00000050)",
      },
      blur = {
        enabled = true,
        size = 6,
        passes = 3,
        brightness = 1.0,
        noise = 0.02,
        vibrancy = 0.2,
        popups = true,
        popups_ignorealpha = 0.3,
      },
    },
  })
  o.window(".*", { no_shadow = false })

  -- Terminali e file manager col vetro, anche sui workspace liberi (dove
  -- Omarchy li fa opachi). Super + Backspace resta l'interruttore per finestra.
  -- foot è a parte: la trasparenza gliela dà il tema (foot.ini).
  o.window({ tag = "terminal", class = "negative:.*[Ff]oot.*" }, { opacity = "0.88 override 0.88 override" })
  o.window("(org\\.gnome\\.Nautilus|org\\.paolo\\.Millnautilus|folio)", { opacity = "0.92 override 0.92 override" })

  -- Barra (la sagoma sono le isole), pannelli e menù della shell.
  hl.layer_rule({
    match = { namespace = "^(omarchy-bar|omarchy-menu|omarchy-notifications|omarchy-osd|omarchy-polkit|omarchy-reminders|omarchy-clipboard|omarchy-emojis|omarchy-keyboard-panel)$" },
    blur = true,
    blur_popups = true,
    ignore_alpha = 0.3,
  })

  -- ── Animazioni di Hypr Motion ─────────────────────────────────────────────
  hl.curve("hyprMotion", { type = "bezier", points = { { 0.05, 0.9 }, { 0.1, 1.05 } } })
  hl.curve("hyprMotionOut", { type = "bezier", points = { { 0.4, 0 }, { 0.2, 1 } } })
  hl.animation({ leaf = "windowsIn", enabled = true, speed = 4, bezier = "hyprMotion", style = "popin 80%" })
  hl.animation({ leaf = "windowsOut", enabled = true, speed = 2.5, bezier = "hyprMotionOut", style = "popin 80%" })
  hl.animation({ leaf = "windowsMove", enabled = true, speed = 3.5, bezier = "hyprMotion" })
  hl.animation({ leaf = "fadeIn", enabled = true, speed = 4, bezier = "hyprMotionOut" })
  hl.animation({ leaf = "fadeOut", enabled = true, speed = 2.5, bezier = "hyprMotionOut" })
end

-- ── Aggancio a metà schermo ─────────────────────────────────────────────────
-- Super + Ctrl + frecce su una finestra libera; ripetuto, la rimette com'era.
-- In un gruppo, sinistra e destra restano quelle di Omarchy.
local POSTI = {
  sinistra = { 0, 0, 0.5, 1 },
  destra = { 0.5, 0, 0.5, 1 },
  alto = { 0, 0, 1, 0.5 },
  basso = { 0, 0.5, 1, 0.5 },
}
local prima = {}

local function numero(v, chiave, indice)
  if type(v) == "table" or type(v) == "userdata" then
    return tonumber(v[chiave] or v[indice]) or 0
  end
  return tonumber(v) or 0
end

local function area(m)
  local w = math.floor(m.width / m.scale + 0.5)
  local h = math.floor(m.height / m.scale + 0.5)
  if (m.transform or 0) % 2 == 1 then w, h = h, w end
  local r = type(m.reserved) == "table" and m.reserved or {}
  local su, giu, sx, dx = r.top or 0, r.bottom or 0, r.left or 0, r.right or 0
  return { x = (m.x or 0) + sx, y = (m.y or 0) + su, w = w - sx - dx, h = h - su - giu }
end

local function metti(finestra, g)
  hl.dispatch(hl.dsp.window.resize({ x = g.w, y = g.h, relative = false, window = finestra }))
  hl.dispatch(hl.dsp.window.move({ x = g.x, y = g.y, relative = false, window = finestra }))
end

local function vicino(a, b)
  for _, k in ipairs({ "x", "y", "w", "h" }) do
    if math.abs(a[k] - b[k]) > 3 then return false end
  end
  return true
end

local function aggancia(posto)
  local f = hl.get_active_window()
  if not f or not f.monitor or (f.fullscreen or 0) ~= 0 then return end
  if not f.floating then
    hl.dispatch(hl.dsp.window.float({ action = "on", window = f }))
  end

  local bordo = tonumber(hl.get_config("general.border_size")) or 2
  local vuoto = 10
  local a, p = area(f.monitor), POSTI[posto]
  -- mezzo vuoto dalla parte dell'altra metà, intero dai lati dello schermo
  local sx = p[1] > 0 and vuoto / 2 or vuoto
  local su = p[2] > 0 and vuoto / 2 or vuoto
  local dx = p[1] + p[3] < 1 and vuoto / 2 or vuoto
  local giu = p[2] + p[4] < 1 and vuoto / 2 or vuoto
  local meta = {
    x = math.floor(a.x + a.w * p[1] + sx + bordo),
    y = math.floor(a.y + a.h * p[2] + su + bordo),
    w = math.floor(a.w * p[3] - sx - dx - bordo * 2),
    h = math.floor(a.h * p[4] - su - giu - bordo * 2),
  }
  local ora = {
    x = numero(f.at, "x", 1), y = numero(f.at, "y", 2),
    w = numero(f.size, "x", 1), h = numero(f.size, "y", 2),
  }

  local voce = prima[f.address]
  if vicino(ora, meta) then
    -- Dopo una ricarica della configurazione la misura di prima non c'è più.
    local w, h = math.min(1100, math.floor(a.w * 0.64)), math.min(760, math.floor(a.h * 0.68))
    metti(f, voce and voce.com_era or {
      w = w, h = h, x = math.floor(a.x + (a.w - w) / 2), y = math.floor(a.y + (a.h - h) / 2),
    })
    prima[f.address] = nil
    return
  end
  -- Da una metà all'altra si ricorda la misura libera; se nel frattempo è stata
  -- spostata a mano, si riparte da qui.
  local com_era = voce and vicino(ora, voce.meta) and voce.com_era or ora
  prima[f.address] = { com_era = com_era, meta = meta }
  metti(f, meta)
end

hl.on("window.destroy", function(f)
  if f and f.address then prima[f.address] = nil end
end)

local function in_gruppo()
  local f = hl.get_active_window()
  return f and f.group and (f.group.size or 0) > 1
end

for tasto, voce in pairs({
  LEFT = { "sinistra", "Aggancia a sinistra", hl.dsp.group.prev() },
  RIGHT = { "destra", "Aggancia a destra", hl.dsp.group.next() },
  UP = { "alto", "Aggancia in alto" },
  DOWN = { "basso", "Aggancia in basso" },
}) do
  o.rebind("SUPER + CTRL + " .. tasto, voce[2], function()
    if voce[3] and in_gruppo() then
      hl.dispatch(voce[3])
    else
      aggancia(voce[1])
    end
  end)
end

-- ── Cursore e accento ───────────────────────────────────────────────────────
for _, base in ipairs({ paths.home .. "/.local/share/icons", "/usr/share/icons" }) do
  local f = io.open(base .. "/Qogir-Ubuntu-Dark/index.theme", "r")
  if f then
    f:close()
    hl.env("XCURSOR_THEME", "Qogir-Ubuntu-Dark")
    break
  end
end

-- L'accento segue lo sfondo, come con Hypr Paper.
o.exec_on_start("$HOME/.local/share/hypr-gnome/accento.py --segui")

local locale = io.open(paths.home .. "/.config/hypr/hypr-gnome-local.lua", "r")
if locale then
  locale:close()
  require("hypr.hypr-gnome-local")
end
