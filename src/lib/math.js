// Pure numeric helpers shared by the renderer, the scene director and the audio code.
// No DOM, WebGL or application state in here: everything is a plain function of its arguments.

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export function lerp(a, b, t) { return a + (b - a) * t; }
// Wrap an angle in degrees to [-180, 180).
export function wrapAngle(a) { return ((a + 180) % 360 + 360) % 360 - 180; }
// Interpolate between two angles in degrees along the shorter arc.
export function lerpAngle(a, b, t) { let d = ((b - a + 540) % 360) - 180; return a + d * t; }
// Palette phase (d) is periodic with period 1, so blend it the short way round the colour wheel.
export function lerpPhase(a, b, t) { return a + ((((b - a) % 1) + 1.5) % 1 - .5) * t; }
// Radical-inverse Halton sequence, used for supersampling jitter.
export function halton(index, base) { let f = 1, r = 0; while (index > 0) {
    f /= base;
    r += f * (index % base);
    index = Math.floor(index / base);
} return r; }
export function midiToHz(m) { return 440 * Math.pow(2, (m - 69) / 12); }
export function randRange(min, max) { return min + Math.random() * (max - min); }
export function pickOne(items) { return items[Math.floor(Math.random() * items.length)]; }
