// Cubic bezier easing, same semantics as CSS cubic-bezier() / Hyprland `bezier =`.
// x1 and x2 must be in [0, 1]; y1 and y2 can go outside to get overshoot.

export const PRESETS = [
    ['Hyprland (default)', '0.05, 0.9, 0.1, 1.05'],
    ['Overshoot morbido', '0.34, 1.56, 0.64, 1'],
    ['Ease out expo', '0.16, 1, 0.3, 1'],
    ['Standard (Material)', '0.4, 0, 0.2, 1'],
    ['Ease in (risucchio)', '0.5, 0, 0.75, 0'],
    ['Lineare', '0, 0, 1, 1'],
];

/**
 * @param {string} str like "0.05, 0.9, 0.1, 1.05"
 * @returns {number[]|null} the four control values, or null if invalid
 */
export function parseBezier(str) {
    const parts = String(str).split(/[\s,]+/).filter(s => s.length > 0).map(Number);
    if (parts.length !== 4 || parts.some(n => !Number.isFinite(n)))
        return null;
    const [x1, , x2] = parts;
    if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1)
        return null;
    return parts;
}

/**
 * @param {number[]} points [x1, y1, x2, y2]
 * @returns {function(number): number} easing: time progress (0..1) -> value
 */
export function makeBezier([x1, y1, x2, y2]) {
    const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
    const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    const sampleX = t => ((ax * t + bx) * t + cx) * t;
    const sampleY = t => ((ay * t + by) * t + cy) * t;
    const slopeX = t => (3 * ax * t + 2 * bx) * t + cx;

    const solveT = x => {
        // Newton-Raphson first, bisection as fallback.
        let t = x;
        for (let i = 0; i < 8; i++) {
            const err = sampleX(t) - x;
            if (Math.abs(err) < 1e-6)
                return t;
            const d = slopeX(t);
            if (Math.abs(d) < 1e-6)
                break;
            t -= err / d;
        }
        let lo = 0, hi = 1;
        t = x;
        for (let i = 0; i < 60; i++) {
            const v = sampleX(t);
            if (Math.abs(v - x) < 1e-6)
                break;
            if (v < x)
                lo = t;
            else
                hi = t;
            t = (lo + hi) / 2;
        }
        return t;
    };

    return x => {
        if (x <= 0)
            return 0;
        if (x >= 1)
            return 1;
        return sampleY(solveT(x));
    };
}
