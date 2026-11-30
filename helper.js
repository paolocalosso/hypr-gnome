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
    return scaled.new_subpixbuf(ox, oy, w, h);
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

const [, bytes] = GLib.file_get_contents(System.programArgs[0]);
const job = JSON.parse(new TextDecoder().decode(bytes));
if (job.mode === 'thumbs')
    thumbs(job);
else if (job.mode === 'covers')
    covers(job);
else if (job.mode === 'compose')
    compose(job);
else
    throw new Error(`modo sconosciuto: ${job.mode}`);
