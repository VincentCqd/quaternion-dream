// Colour palettes for the fractal.
//
// A palette is four RGB triples { a, b, c, d }. The fragment shader turns a value t into a colour
// with the cosine formula
//
//     colour(t) = a + b · cos(2π · (c · t + d))
//
//   a  base colour (the average tone)
//   b  contrast (how far the colour swings either side of a)
//   c  frequency (how many colour bands per unit of t)
//   d  phase (where in the cycle each channel starts; repeats every 1.0)
//
// The palettes the user picks from live here. Palettes that follow the music or animate over time
// read live state, so they stay in app.js (paletteAt, proceduralPaletteAt, audioSyncPaletteAt).
import { lerp, lerpPhase } from './math.js';

/** The selectable fractal palettes, in the order the palette menu and the ‹ › buttons use. */
export const colorThemes = [
    { name: 'AURORA',      a: [.50, .50, .50], b: [.48, .48, .48], c: [1, 1, 1],         d: [0, .10, .20] },
    { name: 'EMBER',       a: [.52, .40, .30], b: [.48, .32, .23], c: [1, .82, .62],     d: [0, .08, .15] },
    { name: 'ABYSS',       a: [.34, .48, .58], b: [.34, .44, .46], c: [1, 1, 1],         d: [.50, .40, .18] },
    { name: 'ULTRAVIOLET', a: [.40, .32, .56], b: [.38, .32, .46], c: [.92, 1.08, .82],  d: [.36, .62, .88] },
    { name: 'TOXIC',       a: [.38, .50, .30], b: [.35, .50, .30], c: [1, 1, 1],         d: [.22, .42, .08] },
    { name: 'ROSE GOLD',   a: [.56, .38, .43], b: [.42, .30, .34], c: [1, .92, .78],     d: [.02, .12, .58] },
    { name: 'NEON',        a: [.48, .46, .56], b: [.48, .48, .44], c: [1, 1, 1],         d: [.35, .62, .95] },
    { name: 'MONOCHROME',  a: [.42, .42, .42], b: [.40, .40, .40], c: [1, 1, 1],         d: [0, 0, 0] }
];

const PALETTE_KEYS = ['a', 'b', 'c', 'd'];

/**
 * Mix two palettes: t = 0 gives `from`, t = 1 gives `to`.
 * The phase term d is blended the short way round, so crossfades don't sweep through
 * unrelated colours. The result has no `name`.
 */
export function blendPalette(from, to, t) {
    const blended = {};
    for (const key of PALETTE_KEYS) {
        const mix = key === 'd' ? lerpPhase : lerp;
        blended[key] = from[key].map((value, channel) => mix(value, to[key][channel], t));
    }
    return blended;
}

/** Copy a palette's four triples, so the copy can be changed without touching the original. */
export function clonePalette(palette) {
    return { a: [...palette.a], b: [...palette.b], c: [...palette.c], d: [...palette.d] };
}
