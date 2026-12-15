// Unit tests for the pure helpers in src/lib. Run with `npm test` (Node's built-in runner, no deps).
import test from 'node:test';
import assert from 'node:assert/strict';
import { clamp, lerp, lerpAngle, lerpPhase, wrapAngle, halton, midiToHz, randRange, pickOne } from '../src/lib/math.js';
import { colorThemes, blendPalette, clonePalette } from '../src/lib/palette.js';

const close = (a, b, eps = 1e-12) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

test('clamp and lerp', () => {
    assert.equal(clamp(5, 0, 1), 1);
    assert.equal(clamp(-5, 0, 1), 0);
    assert.equal(clamp(.3, 0, 1), .3);
    assert.equal(lerp(2, 4, .5), 3);
    assert.equal(lerp(2, 4, 0), 2);
});

test('wrapAngle maps to [-180, 180)', () => {
    assert.equal(wrapAngle(0), 0);
    assert.equal(wrapAngle(190), -170);
    assert.equal(wrapAngle(-190), 170);
    assert.equal(wrapAngle(180), -180);
    assert.equal(wrapAngle(720 + 35), 35);
});

test('lerpAngle takes the shorter arc', () => {
    assert.equal(lerpAngle(170, -170, .5), 180);
    assert.equal(lerpAngle(-170, 170, .5), -180);
    assert.equal(lerpAngle(10, 30, .5), 20);
});

test('lerpPhase wraps with period 1', () => {
    close(lerpPhase(.9, .1, .5), 1.0);
    close(lerpPhase(.1, .9, .5), 0.0);
    close(lerpPhase(.2, .4, .5), .3);
});

test('halton base 2 and 3', () => {
    assert.deepEqual([1, 2, 3, 4].map(i => halton(i, 2)), [.5, .25, .75, .125]);
    [1 / 3, 2 / 3, 1 / 9].forEach((v, i) => close(halton(i + 1, 3), v));
    assert.equal(halton(0, 2), 0);
});

test('midiToHz', () => {
    assert.equal(midiToHz(69), 440);
    close(midiToHz(81), 880);
    close(midiToHz(36), 65.40639132514966, 1e-9);
});

test('randRange and pickOne stay in range', () => {
    for (let i = 0; i < 200; i++) {
        const r = randRange(2, 3);
        assert.ok(r >= 2 && r < 3);
        assert.ok(['a', 'b', 'c'].includes(pickOne(['a', 'b', 'c'])));
    }
});

test('colorThemes are well formed', () => {
    assert.equal(colorThemes.length, 8);
    assert.equal(colorThemes[0].name, 'AURORA');
    for (const t of colorThemes)
        for (const k of ['a', 'b', 'c', 'd']) assert.equal(t[k].length, 3, `${t.name}.${k}`);
});

test('blendPalette endpoints and phase wrap', () => {
    const [a, b] = colorThemes;
    const at0 = blendPalette(a, b, 0), at1 = blendPalette(a, b, 1);
    for (const k of ['a', 'b', 'c', 'd']) at0[k].forEach((v, i) => close(v, a[k][i]));
    for (const k of ['a', 'b', 'c']) at1[k].forEach((v, i) => close(v, b[k][i]));
    const p = { a: [0, 0, 0], b: [0, 0, 0], c: [0, 0, 0], d: [.9, .9, .9] };
    const q = { ...p, d: [.1, .1, .1] };
    blendPalette(p, q, .5).d.forEach(v => close(v, 1));
});

test('clonePalette copies arrays', () => {
    const src = colorThemes[2], copy = clonePalette(src);
    assert.deepEqual(copy, { a: src.a, b: src.b, c: src.c, d: src.d });
    copy.a[0] = 99;
    assert.notEqual(src.a[0], 99);
    assert.equal('name' in copy, false);
});
