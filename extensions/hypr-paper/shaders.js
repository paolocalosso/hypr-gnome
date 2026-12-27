// Hypr Paper — shader: comparsa dello sfondo e sagome delle anteprime
// OPR Torino — Paolo Calosso
//
// Gli shader della comparsa agiscono sull'immagine nuova, che sta sopra lo
// sfondo attuale: decidono quanto è visibile ogni punto (mask, da 0 a 1) e,
// per "ripple" e "pixelate", da dove leggerlo. A progress 0 non si vede
// niente, a 1 si vede tutto.

import GObject from 'gi://GObject';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Shell from 'gi://Shell';

const COMMON = `
uniform float progress;
uniform vec2 size;
uniform vec2 origin;
uniform float angle;
uniform float seed;

float hp_rand(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233)) + seed) * 43758.5453);
}
float hp_noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hp_rand(i), hp_rand(i + vec2(1.0, 0.0)), f.x),
             mix(hp_rand(i + vec2(0.0, 1.0)), hp_rand(i + vec2(1.0, 1.0)), f.x), f.y);
}
// visibile dove d (0..1) e' gia' stato raggiunto da t (0..1), bordo largo s
float hp_reveal(float d, float t, float s) {
  float e = t * (1.0 + s);
  return 1.0 - smoothstep(e - s, e, d);
}
// posizione 0..1 lungo la direzione dir
float hp_along(vec2 uv, vec2 dir, float aspect) {
  vec2 q = (uv - 0.5) * vec2(aspect, 1.0);
  return dot(q, dir) / (abs(dir.x) * aspect + abs(dir.y)) + 0.5;
}
`;

// uv: 0..1; p: come uv ma con x moltiplicata per il rapporto (cerchi tondi);
// o: origine nello spazio di p; far: distanza dell'angolo piu' lontano
const SETUP = `
vec2 uv = cogl_tex_coord_in[0].xy;
float aspect = size.x / size.y;
vec2 p = uv * vec2(aspect, 1.0);
vec2 o = origin * vec2(aspect, 1.0);
vec2 fc = max(o, vec2(aspect, 1.0) - o);
float far = length(fc);
vec2 dir = vec2(cos(angle), sin(angle));
vec2 nrm = vec2(-dir.y, dir.x);
vec2 suv = uv;
float mask = 1.0;
`;

const FINISH = `
cogl_color_out = texture2D(cogl_sampler0, suv) * mask;
`;

const TRANSITIONS = {
    grow: `
mask = hp_reveal(distance(p, o) / far, progress, 0.015);`,

    outer: `
mask = hp_reveal(1.0 - distance(p, o) / far, progress, 0.015);`,

    diagonal: `
mask = hp_reveal(hp_along(uv, dir, aspect), progress, 0.02);`,

    wave: `
float amp = 0.06;
float d = hp_along(uv, dir, aspect);
float side = dot(p, nrm);
d += amp * sin(side * 14.0 + progress * 5.0 + seed);
mask = hp_reveal((d + amp) / (1.0 + 2.0 * amp), progress, 0.012);`,

    // fasce parallele che entrano da lati opposti, una dopo l'altra
    stripes: `
float n = 12.0;
float d = hp_along(uv, dir, aspect);
float band = floor(clamp(hp_along(uv, nrm, aspect), 0.0, 0.9999) * n);
if (mod(band, 2.0) > 0.5)
  d = 1.0 - d;
mask = hp_reveal(clamp(d, 0.0, 1.0) * 0.65 + 0.35 * band / n, progress, 0.012);`,

    // stecche che si aprono, in ritardo l'una sull'altra
    blinds: `
float n = 14.0;
float d = clamp(hp_along(uv, dir, aspect), 0.0, 0.9999) * n;
float t = clamp((progress * 1.5 - 0.5 * floor(d) / n), 0.0, 1.0);
mask = hp_reveal(fract(d), t, 0.04);`,

    // esagoni che crescono, dall'origine verso l'esterno
    honeycomb: `
float cell = 0.085;
vec2 r = vec2(1.0, 1.7320508);
vec2 h = p / cell;
vec2 a = mod(h, r) - r * 0.5;
vec2 b = mod(h - r * 0.5, r) - r * 0.5;
vec2 g = dot(a, a) < dot(b, b) ? a : b;
vec2 c = (h - g) * cell;
vec2 q = abs(g);
float hd = max(dot(q, vec2(0.5, 0.8660254)), q.x) * 2.0;
float d = min(distance(c, o) / far, 1.0);
float t = clamp((progress - 0.65 * d) / 0.35, 0.0, 1.0);
mask = hp_reveal(min(hd, 1.0), t, 0.06);`,

    // diaframma a sette lamelle che ruota mentre si apre
    iris: `
float seg = 6.2831853 / 7.0;
vec2 v = p - o;
float dist = length(v);
float an = dist > 0.0001 ? atan(v.y, v.x) : 0.0;
an += progress * 1.6;
float poly = dist * cos(mod(an, seg) - seg * 0.5);
mask = hp_reveal(poly / far, progress, 0.008);`,

    // cerchio che cresce, col bordo che ondeggia come acqua
    ripple: `
vec2 v = p - o;
float dist = length(v);
float d = dist / far;
float front = progress * 1.05;
float behind = max(front - d, 0.0);
float amt = 0.022 * exp(-behind * 7.0) * (1.0 - progress);
vec2 push = dist > 0.0001 ? v / dist : vec2(0.0);
suv = clamp(uv + push / vec2(aspect, 1.0) * sin(behind * 55.0) * amt, 0.002, 0.998);
mask = hp_reveal(d, progress, 0.05);`,

    dissolve: `
float d = 0.6 * hp_noise(p * 7.0) + 0.28 * hp_noise(p * 19.0) + 0.12 * hp_noise(p * 53.0);
mask = hp_reveal(clamp((d - 0.15) / 0.7, 0.0, 1.0), progress, 0.08);`,

    // blocchi grandi che appaiono a caso e si affinano fino all'immagine
    pixelate: `
float k = clamp((progress - 0.25) / 0.7, 0.0, 1.0);
float cells = floor(mix(14.0, 160.0, k * k * k));
vec2 grid = vec2(floor(cells * aspect), cells);
if (progress < 0.95)
  suv = (floor(uv * grid) + 0.5) / grid;
vec2 big = floor(uv * vec2(floor(14.0 * aspect), 14.0));
mask = hp_reveal(hp_rand(big), clamp(progress / 0.45, 0.0, 1.0), 0.35);`,
};

export const isShaderEffect = name => name in TRANSITIONS;

const _classes = new Map();

// Una classe per shader: la pipeline è della classe, non dell'effetto.
// Fino a GNOME 50 si estende Shell.GLSLEffect, che dalla 51 non c'è più: lì
// c'è Clutter.ShaderEffect, con lo snippet e gli uniform indicati per nome.
// setUniforms({nome: [valori]}) è uguale per tutte e due.
function shaderClass(name, declarations, code, uniforms) {
    let klass = _classes.get(name);
    if (!klass) {
        const GTypeName = `HyprPaperShader_${name}`;
        klass = Shell.GLSLEffect
            ? legacyClass(GTypeName, declarations, code, uniforms)
            : snippetClass(GTypeName, declarations, code);
        _classes.set(name, klass);
    }
    return klass;
}

const legacyClass = (GTypeName, declarations, code, uniforms) => GObject.registerClass({
    GTypeName,
}, class extends Shell.GLSLEffect {
    _init(params) {
        super._init(params);
        this._loc = {};
        for (const u of uniforms)
            this._loc[u] = this.get_uniform_location(u);
    }

    vfunc_build_pipeline() {
        this.add_glsl_snippet(Cogl.SnippetHook.FRAGMENT, declarations, code, true);
    }

    setUniforms(values) {
        for (const [u, v] of Object.entries(values)) {
            if (this._loc[u] >= 0)      // -1: lo shader non lo usa
                this.set_uniform_float(this._loc[u], v.length, v);
        }
        this.queue_repaint();
    }
});

const snippetClass = (GTypeName, declarations, code) => GObject.registerClass({
    GTypeName,
}, class extends Clutter.ShaderEffect {
    vfunc_get_static_snippet() {
        const snippet = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, declarations, null);
        snippet.set_replace(code);
        return snippet;
    }

    setUniforms(values) {
        for (const [u, v] of Object.entries(values))
            this.set_uniform_float(u, v.length, v);
        this.queue_repaint();
    }
});

/** Effetto di comparsa `name`; il chiamante aggiorna l'uniform `progress`. */
export function transitionEffect(name, {width, height, origin, angle, seed}) {
    const Klass = shaderClass(`fx_${name}`, COMMON, SETUP + TRANSITIONS[name] + FINISH,
        ['progress', 'size', 'origin', 'angle', 'seed']);
    const effect = new Klass();
    effect.setUniforms({
        progress: [0],
        size: [width, height],
        origin,
        angle: [angle * Math.PI / 180],
        seed: [seed],
    });
    return effect;
}

// ── sagome delle anteprime (fetta inclinata, esagono): ritaglio e bordo

const SHAPE_DECL = `
uniform vec2 size;
uniform float skew;
uniform float radius;
uniform float border;
uniform vec4 border_color;
`;

const SHAPE_SETUP = `
vec2 c = (cogl_tex_coord_in[0].xy - 0.5) * size;
vec2 hs = size * 0.5 - 2.0;
float d;
`;

const SHAPES = {
    slice: `
float sx = c.x + skew * c.y / size.y;
float cosa = size.y / length(vec2(size.y, skew));
vec2 q = vec2((abs(sx) - (hs.x - abs(skew) * 0.5)) * cosa, abs(c.y) - hs.y) + radius;
d = min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - radius;`,

    hexagon: `
vec2 k = vec2(-0.8660254, 0.5);
vec2 q = abs(c.yx);
float ap = min(hs.x, hs.y * 0.8660254) - radius;
q -= 2.0 * min(dot(k, q), 0.0) * k;
q -= vec2(clamp(q.x, -0.5773503 * ap, 0.5773503 * ap), ap);
d = length(q) * sign(q.y) - radius;`,
};

const SHAPE_FINISH = `
vec4 col = texture2D(cogl_sampler0, cogl_tex_coord_in[0].xy);
float edge = border > 0.0 ? smoothstep(-border - 0.7, -border + 0.7, d) * border_color.a : 0.0;
col = mix(col, vec4(border_color.rgb, 1.0), edge);
cogl_color_out = col * (1.0 - smoothstep(-0.7, 0.7, d)) * cogl_color_in.a;
`;

/** Ritaglia `actor` a forma di 'slice' o 'hexagon', seguendone le dimensioni. */
export function addShape(actor, shape, {skew = 0, radius = 0}) {
    const Klass = shaderClass(`shape_${shape}`, SHAPE_DECL, SHAPE_SETUP + SHAPES[shape] + SHAPE_FINISH,
        ['size', 'skew', 'radius', 'border', 'border_color']);
    const effect = new Klass();
    const resize = () => effect.setUniforms({size: [Math.max(1, actor.width), Math.max(1, actor.height)]});
    effect.setUniforms({skew: [skew], radius: [radius], border: [0], border_color: [0, 0, 0, 0]});
    resize();
    actor.connect('notify::size', resize);
    actor.add_effect_with_name('hp-shape', effect);
    return effect;
}
