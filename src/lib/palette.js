// Colour palettes for the fractal shader. A palette is { a, b, c, d }, each an RGB triple, used as
// colour(t) = a + b·cos(2π(c·t + d)) in the fragment shader.
import { lerp, lerpPhase } from './math.js';

export const colorThemes = [
    { name: 'AURORA', a: [.50, .50, .50], b: [.48, .48, .48], c: [1, 1, 1], d: [0, .10, .20] },
    { name: 'EMBER', a: [.52, .40, .30], b: [.48, .32, .23], c: [1, .82, .62], d: [0, .08, .15] },
    { name: 'ABYSS', a: [.34, .48, .58], b: [.34, .44, .46], c: [1, 1, 1], d: [.50, .40, .18] },
    { name: 'ULTRAVIOLET', a: [.40, .32, .56], b: [.38, .32, .46], c: [.92, 1.08, .82], d: [.36, .62, .88] },
    { name: 'TOXIC', a: [.38, .50, .30], b: [.35, .50, .30], c: [1, 1, 1], d: [.22, .42, .08] },
    { name: 'ROSE GOLD', a: [.56, .38, .43], b: [.42, .30, .34], c: [1, .92, .78], d: [.02, .12, .58] },
    { name: 'NEON', a: [.48, .46, .56], b: [.48, .48, .44], c: [1, 1, 1], d: [.35, .62, .95] },
    { name: 'MONOCHROME', a: [.42, .42, .42], b: [.40, .40, .40], c: [1, 1, 1], d: [0, 0, 0] }
];
// Blend two palettes; the phase term d goes the short way round.
export function blendPalette(a, b, t) { const out = {}; for (const k of ['a', 'b', 'c', 'd'])
    out[k] = a[k].map((v, i) => k === 'd' ? lerpPhase(v, b[k][i], t) : lerp(v, b[k][i], t)); return out; }
export function clonePalette(p) { return { a: [...p.a], b: [...p.b], c: [...p.c], d: [...p.d] }; }
