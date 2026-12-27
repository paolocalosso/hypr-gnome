// Hypr Paper — helper eseguito fuori da gnome-shell (gjs -m helper.js job.json)
// così il caricamento/scalatura delle immagini non blocca il compositor.
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import System from 'system';

function load(src) {
    let pb = GdkPixbuf.Pixbuf.new_from_file(src);
    pb = pb.apply_embedded_orientation() ?? pb;
    return pb;
}

// Scala in modalità "cover" e ritaglia al centro a w×h
function cover(pb, w, h) {
    const iw = pb.get_width(), ih = pb.get_height();
    const s = Math.max(w / iw, h / ih);
    const sw = Math.max(w, Math.ceil(iw * s));
    const sh = Math.max(h, Math.ceil(ih * s));
    const scaled = pb.scale_simple(sw, sh, GdkPixbuf.InterpType.BILINEAR);
    const ox = Math.floor((sw - w) / 2), oy = Math.floor((sh - h) / 2);
    return flatten(scaled.new_subpixbuf(ox, oy, w, h));
}

// Via la trasparenza (su nero): il JPEG non la prevede, i caricatori nuovi
// (glycin) rifiutano di salvarla e copy_area non copia da RGBA a RGB.
function flatten(pb) {
    if (!pb.get_has_alpha())
        return pb;
    const w = pb.get_width(), h = pb.get_height();
    const out = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, w, h);
    out.fill(0x000000ff);
    pb.composite(out, 0, 0, w, h, 0, 0, 1, 1, GdkPixbuf.InterpType.NEAREST, 255);
    return out;
}

function thumbs(job) {
    for (const {src, dest} of job.items) {
        try {
            const t = cover(load(src), job.width, job.height);
            t.savev(dest, 'jpeg', ['quality'], ['88']);
            print(`thumb ${dest}`);
        } catch (e) {
            printerr(`thumb failed ${src}: ${e.message}`);
        }
    }
}

// Immagini a misura di monitor per l'effetto di comparsa
function covers(job) {
    const cache = new Map();
    for (const {src, dest, w, h} of job.items) {
        try {
            let pb = cache.get(src);
            if (!pb) {
                pb = load(src);
                cache.set(src, pb);
            }
            cover(pb, w, h).savev(dest, 'jpeg', ['quality'], ['92']);
            print(`cover ${dest}`);
        } catch (e) {
            printerr(`cover failed ${src}: ${e.message}`);
        }
    }
}

function compose(job) {
    const canvas = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, job.width, job.height);
    canvas.fill(0x000000ff);
    const cache = new Map();
    for (const it of job.items) {
        const key = `${it.src}|${it.w}x${it.h}`;
        let part = cache.get(key);
        if (!part) {
            part = cover(load(it.src), it.w, it.h);
            cache.set(key, part);
        }
        part.copy_area(0, 0, it.w, it.h, canvas, it.x, it.y);
    }
    canvas.savev(job.out, 'jpeg', ['quality'], ['95']);
    print(`composed ${job.out}`);
}

// ── colore d'accento di uno sfondo (per il bordo delle finestre di RWC)
//
// L'immagine ridotta a ~120 px viene divisa in gruppi per tinta, saturazione
// e luminosità. Tra i gruppi abbastanza presenti (≥ 1,5% dei pixel) si sceglie
// il più "vivace": saturo, non scuro (le ombre sono escluse) né abbagliante, con un peso
// minore per la quantità. Il colore è la media dei pixel del gruppo, poi
// portato a una luminosità che si vede come bordo. Senza colori saturi si
// prende il gruppo dominante.

function rgbToHsv(r, g, b) {
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d > 0) {
        if (max === r)
            h = ((g - b) / d) % 6;
        else if (max === g)
            h = (b - r) / d + 2;
        else
            h = (r - g) / d + 4;
        h /= 6;
        if (h < 0)
            h += 1;
    }
    return [h, max === 0 ? 0 : d / max, max / 255];
}

function hsvToRgb(h, s, v) {
    const i = Math.floor(h * 6), f = h * 6 - i;
    const p = v * (1 - s), q = v * (1 - f * s), t = v * (1 - (1 - f) * s);
    const [r, g, b] = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6];
    return [r, g, b].map(x => Math.round(x * 255));
}

// Gruppi di colore di un'immagine ridotta a ~120 px: per tinta (18 spicchi),
// saturazione e luminosità; i grigi in un gruppo per luminosità.
function analyze(src) {
    let pb = load(src);
    const k = 120 / Math.max(pb.get_width(), pb.get_height());
    if (k < 1)
        pb = pb.scale_simple(Math.max(1, Math.round(pb.get_width() * k)),
            Math.max(1, Math.round(pb.get_height() * k)), GdkPixbuf.InterpType.BILINEAR);
    const w = pb.get_width(), h = pb.get_height();
    const stride = pb.get_rowstride(), n = pb.get_n_channels(), alpha = pb.get_has_alpha();
    const px = pb.get_pixels();

    const groups = new Map();
    let total = 0;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const o = y * stride + x * n;
            if (alpha && px[o + 3] < 128)
                continue;
            const r = px[o], g = px[o + 1], b = px[o + 2];
            const [hh, ss, vv] = rgbToHsv(r, g, b);
            // tinte in 18 spicchi; i grigi (poco saturi) in un gruppo per luminosità
            const key = ss < 0.15
                ? `g${Math.min(3, Math.floor(vv * 4))}`
                : `${Math.floor(hh * 18) % 18}:${Math.min(2, Math.floor(ss * 3))}:${Math.min(2, Math.floor(vv * 3))}`;
            let grp = groups.get(key);
            if (!grp) {
                grp = {n: 0, r: 0, g: 0, b: 0};
                groups.set(key, grp);
            }
            grp.n++;
            grp.r += r;
            grp.g += g;
            grp.b += b;
            total++;
        }
    }
    if (!total)
        return null;
    for (const grp of groups.values()) {
        grp.mean = [grp.r / grp.n, grp.g / grp.n, grp.b / grp.n];
        grp.hsv = rgbToHsv(...grp.mean);
        grp.share = grp.n / total;
    }
    return [...groups.values()];
}

function accentColor(groups) {
    let best = null, bestScore = -1, dominant = null;
    for (const grp of groups) {
        const [, ss, vv] = grp.hsv;
        if (!dominant || grp.n > dominant.n)
            dominant = grp;
        const share = grp.share;
        // ombre e zone quasi nere non sono un accento, anche se sature
        if (share < 0.015 || ss < 0.2 || vv < 0.3)
            continue;
        const light = vv < 0.45 ? Math.pow(vv / 0.45, 2) : vv > 0.95 ? 0.6 : 1;
        const score = Math.pow(share, 0.35) * Math.pow(ss, 1.6) * light;
        if (score > bestScore) {
            bestScore = score;
            best = grp;
        }
    }
    const pick = best ?? dominant;
    const [hh, ss, vv] = pick.hsv;
    // visibile come bordo: né spento né abbagliante
    return hsvToRgb(hh, best ? Math.max(0.35, Math.min(0.9, ss)) : ss,
        Math.max(0.55, Math.min(0.9, vv)));
}

// ── palette di uno sfondo (per tabby-hypr-palette)
//
// Fino a 8 colori medi dei gruppi più presenti, con un peso in più per i
// saturi, scelti in modo che siano diversi tra loro: tinte distanti almeno
// ~15° tra i colori saturi, luminosità distanti tra i grigi, un solo scuro. In ordine di
// importanza; i valori sono quelli dell'immagine, chi li usa li adatta.
function hueDistance(a, b) {
    const d = Math.abs(a - b) % 1;
    return Math.min(d, 1 - d);
}

function paletteColors(groups, max = 8) {
    // i colori molto scuri contano come uno solo: la loro tinta non si vede
    const dark = g => g.hsv[2] < 0.25;
    const candidates = groups
        .filter(g => g.share >= 0.005)
        .map(g => ({g, score: Math.sqrt(g.share) * (0.35 + g.hsv[1]) * (dark(g) ? 0.4 : 1)}))
        .sort((a, b) => b.score - a.score);
    const picked = [];
    for (const {g} of candidates) {
        const [h, s, v] = g.hsv;
        const clash = picked.some(p => {
            const [ph, ps, pv] = p.hsv;
            if (dark(g) || dark(p))
                return dark(g) && dark(p);
            if (s >= 0.2 && ps >= 0.2)
                return hueDistance(h, ph) < 0.04 && Math.abs(v - pv) < 0.35;
            return Math.abs(v - pv) < 0.15 && Math.abs(s - ps) < 0.2;
        });
        if (!clash)
            picked.push(g);
        if (picked.length >= max)
            break;
    }
    return picked.map(g => g.mean.map(x => Math.round(x)));
}

function colors(job) {
    const out = {};
    for (const {src} of job.items) {
        try {
            const groups = analyze(src);
            out[src] = groups ? {accent: accentColor(groups), palette: paletteColors(groups)} : null;
        } catch (e) {
            printerr(`color failed ${src}: ${e.message}`);
        }
    }
    print(JSON.stringify(out));
}

const [, bytes] = GLib.file_get_contents(System.programArgs[0]);
const job = JSON.parse(new TextDecoder().decode(bytes));
if (job.mode === 'thumbs')
    thumbs(job);
else if (job.mode === 'covers')
    covers(job);
else if (job.mode === 'compose')
    compose(job);
else if (job.mode === 'colors')
    colors(job);
else
    throw new Error(`modo sconosciuto: ${job.mode}`);
