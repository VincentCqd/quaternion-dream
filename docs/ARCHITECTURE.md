# Architecture notes

This document maps the current implementation. It describes the code as it exists; it is not a promise that every subsystem is already modular or independently testable.

## Runtime model

QJ/OS is a static browser application. `index.html` loads `src/styles.css` and `src/app.js`. The application uses native browser APIs and has no runtime package dependencies.

The main script is intentionally kept as one file for now. It relies on shared application state, DOM references and event handlers. Splitting it into ES modules is a reasonable future refactor, but should be done as a deliberate change with regression testing.

## Rendering pipeline

1. The application requests a WebGL2 context from the main `#gl` canvas.
2. Vertex and fragment shader source are declared in the `vertex` and `fragment` template literals near the top of `src/app.js`.
3. The fragment shader evaluates the quaternion Julia distance estimator, ray-marches the surface, estimates normals and shades the surface.
4. `draw()` handles viewport sizing, quality scaling, camera uniforms, palette uniforms, render style and stereo passes.
5. The 2D slice previews use Canvas 2D and are refreshed independently from the main WebGL frame.

The `uCoverageMode` shader branch and `probeSceneCoverage()` provide a low-resolution visibility estimate for scene/zoom candidate checks. This is separate from the final full-resolution render.

## State and controls

- `state` holds the main fractal, camera, quality and audio parameters.
- `specs` defines the UI metadata and allowed ranges for adjustable parameters.
- `setParam()` is the common route for many parameter edits and refreshes the relevant UI/render state.
- Camera keyboard, pointer, wheel and drag handlers are wired near the bottom of `src/app.js`.
- The terminal command handler provides a second interface for a subset of controls.

## Audio and motion

The audio subsystem supports local file input, captured tab audio and the local synthesizer. Web Audio analysis produces smoothed frequency-band and beat data in `audioBands`.

`updateAudioDrivenState()` uses that analysis to animate quaternion parameters and camera movement. `advanceAudioScene()` selects the next curated or procedural scene. `planZoomMotion()` plans broader camera zoom movement, while beat accents are layered onto the zoom trajectory.

The visibility limiter is intentionally non-destructive: it damps audio-driven movement when the rendered surface becomes sparse rather than snapping the camera or fractal parameters to a previous state.

## Colour systems

There are two distinct colour paths:

- **Manual / normal rendering:** uses the selected global palette and the Color Waves controls.
- **Audio Sync:** the `uAudioSync` shader branch uses the live spectrum and beat information. The palette target is built by `audioSyncPaletteAt()`. When Audio Sync is active, the manual Color Waves toggle, speed, scale and intensity are bypassed.

Procedural mode can generate new palette harmonies at scene transitions. The manual palette remains the non-procedural/global palette underneath.

## Viewport HUD and persistence

The HUD windows are draggable and resizable. `hudWindowIds` and `hudMinimumSizes` define the floating panels and their minimum dimensions. The layout code stores pixel sizes and edge-relative anchors so panels remain stable across viewport resizing and browser fullscreen changes.

Regular and presentation layouts/visibility are stored separately. Preferences such as render mode, selected palette, key bindings, spectrum style, random scene palettes and idle Auto behaviour are stored in `localStorage` under `qjos.*` keys.

## Suggested refactoring sequence

If the codebase grows, a low-risk sequence would be:

1. Add tests around quaternion math helpers and parameter clamping.
2. Move shader strings to separate `.glsl` files (requires asynchronous loading or a bundling step).
3. Extract pure math and palette helpers into modules.
4. Extract Web Audio input/analysis into an audio subsystem.
5. Extract HUD persistence and layout handling.
6. Convert the remaining shared runtime state into an explicit application object before splitting event handlers into modules.

Avoid splitting the current script into modules without first deciding how shared state and initialization order will be managed.
