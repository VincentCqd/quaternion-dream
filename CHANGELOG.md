# Changelog

## Unreleased

- Code: `src/app.js` now loads as an ES module and imports pure math and palette helpers from `src/lib/math.js` and `src/lib/palette.js`, with unit tests (`npm test`). No behaviour change, except that the app must now be opened through a local server rather than from `file://`.

## 0.2.0 — 2026-12-15

- Phones and tablets: detected from touch hardware and screen size (so it also works in the browser's "Desktop site" mode). Portrait puts the settings panel under the 3D view, landscape beside it; the terminal and most floating panels start hidden (switch them back on in the HUD tab). Lower default render scale, a pixel budget of about 0.5 megapixels and 6 still-frame samples instead of 16.
- Recover from a lost GPU context instead of leaving a blank (white) view: the renderer and 2D slices are rebuilt and the pixel budget is halved for the rest of the session. Non-finite pixel values fall back to the background colour.
- Fixed shader startup: `#version 300 es` must be on the first line of each shader.
- Colour: palettes now colour the fractal with Color Waves off; procedural music palettes reach the screen; palette source changes crossfade from what is on screen; palette labels agree; theme crossfades take the short way round the colour wheel.
- Audio Sync colour no longer strobes: colour phases are integrated per frame from smoothed bands instead of `rate × uTime`, and beats pulse the glow rather than the hue.
- Fast slider drags no longer freeze the page: renders are coalesced to one per frame and the CPU-drawn 2D slices are throttled.
- Anti-aliasing: rays stop at pixel scale with edge coverage blending, plus progressive 16× supersampling while the view is still.
- New Fractal tab sliders: EDGE SMOOTHING and BRIGHTNESS (both saved in `localStorage`).
- The palette is now the fractal's base colour: the surface starts from the palette's own tone instead of a fixed green, and Color Wave Intensity / Audio Color Drive set how strongly the palette's colour bands stand out. Intensity no longer changes how fast the waves appear to move, and it applies with Color Waves off too (frozen bands).
- Key hints on the Fractal and View tabs and in the viewport follow the current key map instead of fixed keys.
- 2D slice panels render on the GPU (WebGL2, CPU fallback): ~60 ms → under 1 ms per redraw at large panel sizes, so they update every frame without stalling the app; the orthogonal slice now matches its panel resolution.

## 0.1.0 — initial GitHub-ready source package

- Added a static project structure with separate HTML, CSS and JavaScript files.
- Formatted the JavaScript and embedded GLSL shader source for easier maintenance.
- Documented startup, architecture, audio sync colour ownership, scene motion and HUD persistence.
- Added Windows and Unix local-server launchers.
- Preserved the current application feature set and browser-local preferences.
