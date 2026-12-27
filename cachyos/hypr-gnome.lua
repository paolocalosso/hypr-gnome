-- hypr-gnome su CachyOS: solo ciò che CachyOS non ha già.
-- Installato da hypr-gnome/cachyos/install.sh in ~/.config/hypr/hypr-gnome.lua e
-- caricato da hyprland.lua dopo i file di CachyOS. I gusti di questo PC vanno in
-- ~/.config/hypr/hypr-gnome-local.lua, che vince su tutto.

local CASA = os.getenv("HOME")

-- ── Finestre libere, non affiancate ─────────────────────────────────────────
-- Super + Alt + Spazio affianca o libera la singola finestra. Per tornare
-- all'affiancamento di CachyOS, in hypr-gnome-local.lua:
--   hl.window_rule({ name = "hypr-gnome-libere", enabled = false })
hl.window_rule({ name = "hypr-gnome-libere", match = { class = ".*" }, float = true })

-- ── Angoli, ombre, blur ─────────────────────────────────────────────────────
-- Il colore dei bordi lo scrive Noctalia (noctalia.lua), con l'accento.
hl.config({
  general = {
    border_size = 2,
    snap = { enabled = true, respect_gaps = true },
  },
  decoration = {
    rounding = 18,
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

-- ── Animazioni di Hypr Motion ───────────────────────────────────────────────
hl.curve("hyprMotion", { type = "bezier", points = { { 0.05, 0.9 }, { 0.1, 1.05 } } })
hl.curve("hyprMotionOut", { type = "bezier", points = { { 0.4, 0 }, { 0.2, 1 } } })
hl.animation({ leaf = "windowsIn", enabled = true, speed = 4, bezier = "hyprMotion", style = "popin 80%" })
hl.animation({ leaf = "windowsOut", enabled = true, speed = 2.5, bezier = "hyprMotionOut", style = "popin 80%" })
hl.animation({ leaf = "windowsMove", enabled = true, speed = 3.5, bezier = "hyprMotion" })
hl.animation({ leaf = "fadeIn", enabled = true, speed = 4, bezier = "hyprMotionOut" })
hl.animation({ leaf = "fadeOut", enabled = true, speed = 2.5, bezier = "hyprMotionOut" })

-- ── Aggancio a metà schermo ─────────────────────────────────────────────────
-- Super + Ctrl + frecce; ripetuto, rimette la finestra com'era.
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
  local vuoto = 8 -- come gaps_out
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

local function rilega(tasti, azione)
  hl.unbind(tasti)
  hl.bind(tasti, azione)
end

for tasto, posto in pairs({ Left = "sinistra", Right = "destra", Up = "alto", Down = "basso" }) do
  rilega("SUPER + CONTROL + " .. tasto, function() aggancia(posto) end)
end

-- Su quelle frecce CachyOS cambia workspace: qui come in GNOME, Super + Pag.
rilega("SUPER + Prior", hl.dsp.focus({ workspace = "m-1" }))
rilega("SUPER + Next", hl.dsp.focus({ workspace = "m+1" }))
rilega("SUPER + SHIFT + Prior", hl.dsp.window.move({ workspace = "m-1" }))
rilega("SUPER + SHIFT + Next", hl.dsp.window.move({ workspace = "m+1" }))
rilega("SUPER + CONTROL + Next", hl.dsp.focus({ workspace = "emptym" }))

-- Con --millnautilus, Super + E apre lui invece di Dolphin.
local mill = io.open(CASA .. "/.local/share/applications/millnautilus.desktop", "r")
if mill then
  mill:close()
  rilega("SUPER + E", hl.dsp.exec_cmd("uwsm app -- millnautilus.desktop"))
end

-- ── Cursore ─────────────────────────────────────────────────────────────────
for _, base in ipairs({ CASA .. "/.local/share/icons", "/usr/share/icons" }) do
  local f = io.open(base .. "/Qogir-Ubuntu-Dark/index.theme", "r")
  if f then
    f:close()
    hl.env("XCURSOR_THEME", "Qogir-Ubuntu-Dark")
    hl.env("HYPRCURSOR_THEME", "Qogir-Ubuntu-Dark")
    hl.on("hyprland.start", function() hl.exec_cmd("hyprctl setcursor Qogir-Ubuntu-Dark 24") end)
    break
  end
end

local locale = io.open(CASA .. "/.config/hypr/hypr-gnome-local.lua", "r")
if locale then
  locale:close()
  require("hypr-gnome-local")
end
