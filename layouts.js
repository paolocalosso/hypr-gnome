// Hypr Paper — disposizioni delle anteprime nel picker
// OPR Torino — Paolo Calosso
//
// Ogni disposizione dice quanto è grande la zona visibile, dove sta
// l'anteprima `i` quando è selezionata la `sel`, e di quanto scorre la
// striscia che le contiene. Il picker anima da una posizione all'altra.
//   place(i, sel) → {x, y, w, scale, opacity, rot}   (rot: gradi, asse verticale)
//   scroll(sel)   → {x, y}
//   cols          → colonne, se ↑/↓ si muovono tra le righe
//   shape         → sagoma disegnata dallo shader (vedi shaders.js)

const GAP = 22;

function carousel({tw, th, n, maxW, full}) {
    const width = full ? maxW : Math.min(maxW, (tw + GAP) * 7);
    return {
        width, height: Math.round(th * 1.3), itemH: th,
        place: (i, sel) => ({
            x: i * (tw + GAP), y: Math.round(th * 0.15), w: tw,
            scale: i === sel ? 1.12 : 0.9,
            opacity: i === sel ? 255 : 150,
            rot: 0,
        }),
        scroll: sel => ({x: Math.round(width / 2 - (sel * (tw + GAP) + tw / 2)), y: 0}),
        n,
    };
}

// Parallelogrammi stretti; quello selezionato si allarga (come skwd-wall)
function slices({tw, th, n, maxW, radius, full}) {
    const itemH = Math.round(th * 1.35);
    const skew = Math.round(itemH * 0.22);
    const narrow = Math.round(tw * 0.34) + skew;
    const wide = Math.round(tw * 1.3) + skew;
    const step = narrow - skew + 8;         // le fette si incastrano
    const width = full ? maxW : Math.min(maxW, wide + step * 12);
    return {
        width, height: itemH + 12, itemH,
        shape: 'slice', skew, radius: Math.min(radius, Math.round(tw * 0.12)),
        place: (i, sel) => ({
            x: i * step + (i > sel ? wide - narrow : 0), y: 6,
            w: i === sel ? wide : narrow,
            scale: 1,
            opacity: i === sel ? 255 : 165,
            rot: 0,
        }),
        scroll: sel => ({x: Math.round(width / 2 - (sel * step + wide / 2)), y: 0}),
        n,
    };
}

function coverflow({tw, th, n, maxW, full}) {
    const step = Math.round(tw * 0.36);
    const first = Math.round(tw * 0.74);
    const width = full ? maxW : Math.min(maxW, Math.round(tw * 5.2));
    return {
        width, height: Math.round(th * 1.4), itemH: th,
        perspective: tw * 2.6,
        place: (i, sel) => {
            const k = i - sel, side = Math.sign(k);
            return {
                x: Math.round(width / 2 - tw / 2 + side * (first + (Math.abs(k) - 1) * step)),
                y: Math.round(th * 0.2), w: tw,
                scale: k ? 0.95 : 1.15,
                opacity: 255,               // si sovrappongono: niente trasparenza
                rot: -side * 52,
            };
        },
        scroll: () => ({x: 0, y: 0}),
        n,
    };
}

// Righe visibili: quante ne stanno, da 1 a `max`
const fitRows = (maxH, pitch, rows, max) => Math.max(1, Math.min(max, rows, Math.floor(maxH / pitch)));

// Scorrimento che tiene la riga selezionata verso il centro, sempre a righe intere
function scrollRows(row, pitch, rows, visible) {
    const first = Math.max(0, Math.min(rows - visible, row - Math.floor((visible - 1) / 2)));
    return -first * pitch;
}

function grid({tw, th, n, maxW, maxH, full}) {
    const w = Math.round(tw * 0.72), h = Math.round(th * 0.72);
    const px = w + 16, py = h + 16;
    const pad = 8;                          // spazio per l'ingrandimento
    const cols = Math.max(1, Math.min(full ? 10 : 6, Math.max(1, n), Math.floor((maxW - 2 * pad) / px)));
    const rows = Math.max(1, Math.ceil(n / cols));
    const visible = fitRows(maxH - 2 * pad, py, rows, full ? 8 : 4);
    const height = visible * py + 2 * pad;
    return {
        width: cols * px + 2 * pad, height, itemH: h, cols,
        place: (i, sel) => ({
            x: pad + (i % cols) * px + 8, y: pad + Math.floor(i / cols) * py + 8, w,
            scale: i === sel ? 1.07 : 1,
            opacity: i === sel ? 255 : 170,
            rot: 0,
        }),
        scroll: sel => ({x: 0, y: scrollRows(Math.floor(sel / cols), py, rows, visible)}),
        n,
    };
}

function hexagon({tw, n, maxW, maxH, radius, full}) {
    const w = Math.round(tw * 0.62), h = Math.round(w * 1.1547);
    const px = w + 6, py = Math.round(h * 0.75) + 5;
    const pad = 14;
    const cols = Math.max(1, Math.min(full ? 12 : 8, Math.max(1, n), Math.floor((maxW - 2 * pad - px / 2) / px)));
    const rows = Math.max(1, Math.ceil(n / cols));
    const extra = h - py;                   // l'ultima riga sporge sotto
    const visible = fitRows(maxH - extra - 2 * pad, py, rows, full ? 8 : 4);
    const height = visible * py + extra + 2 * pad;
    return {
        width: Math.round(cols * px + (rows > 1 ? px / 2 : 0) + 2 * pad), height, itemH: h, cols,
        shape: 'hexagon', radius: Math.min(radius, Math.round(w * 0.12)),
        place: (i, sel) => {
            const row = Math.floor(i / cols);
            return {
                x: Math.round(pad + (i % cols) * px + (row % 2) * px / 2 + 3), y: pad + row * py, w,
                scale: i === sel ? 1.1 : 1,
                opacity: i === sel ? 255 : 165,
                rot: 0,
            };
        },
        scroll: sel => ({x: 0, y: scrollRows(Math.floor(sel / cols), py, rows, visible)}),
        n,
    };
}

const BUILDERS = {carousel, slices, coverflow, grid, hexagon};

/** Disposizioni a più righe */
export const ROW_LAYOUTS = ['grid', 'hexagon'];

/** opts: {tw, th, n, maxW, maxH, radius, full}   (full: a tutto schermo, usa tutta la larghezza) */
export function makeLayout(name, opts) {
    return (BUILDERS[name] ?? carousel)(opts);
}
