// Small numeric helpers used across QJ/OS: the renderer, the scene director and the audio code.
//
// Every function here is "pure": its result depends only on its arguments (or, for the two
// random helpers, on Math.random). Nothing touches the DOM, WebGL or the application state,
// which is what lets tests/lib.test.js run them under plain Node.

// ---------------------------------------------------------------------------------------------
// Ranges and interpolation
// ---------------------------------------------------------------------------------------------

/** Limit `value` to the range [min, max]. */
export function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

/** Linear interpolation: t = 0 gives `from`, t = 1 gives `to`. */
export function lerp(from, to, t) {
    return from + (to - from) * t;
}

// ---------------------------------------------------------------------------------------------
// Angles (degrees)
// ---------------------------------------------------------------------------------------------

/** Wrap an angle in degrees into [-180, 180). Example: 190 → -170. */
export function wrapAngle(degrees) {
    return ((degrees + 180) % 360 + 360) % 360 - 180;
}

/**
 * Interpolate between two angles in degrees along the shorter arc,
 * so going from 170° to -170° passes through 180°, not through 0°.
 */
export function lerpAngle(from, to, t) {
    const shortestDelta = ((to - from + 540) % 360) - 180;
    return from + shortestDelta * t;
}

/**
 * Interpolate a phase that repeats every 1.0 (the palette's `d` term), the short way round.
 * Example: halfway from 0.9 to 0.1 is 1.0 (same colour as 0.0), not 0.5.
 */
export function lerpPhase(from, to, t) {
    const shortestDelta = (((to - from) % 1) + 1.5) % 1 - .5;
    return from + shortestDelta * t;
}

// ---------------------------------------------------------------------------------------------
// Sampling, sound and randomness
// ---------------------------------------------------------------------------------------------

/**
 * The `index`-th value of the Halton low-discrepancy sequence in the given `base`, in [0, 1).
 * Used to spread supersampling jitter evenly over a pixel.
 * Base 2 gives 0.5, 0.25, 0.75, 0.125, …
 */
export function halton(index, base) {
    let fraction = 1;
    let result = 0;
    while (index > 0) {
        fraction /= base;
        result += fraction * (index % base);
        index = Math.floor(index / base);
    }
    return result;
}

/** Frequency in Hz of a MIDI note number (69 = A4 = 440 Hz, +12 = one octave up). */
export function midiToHz(note) {
    return 440 * Math.pow(2, (note - 69) / 12);
}

/** A random number in [min, max). */
export function randRange(min, max) {
    return min + Math.random() * (max - min);
}

/** A random element of a non-empty array. */
export function pickOne(items) {
    return items[Math.floor(Math.random() * items.length)];
}
