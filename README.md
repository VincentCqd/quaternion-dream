# QJ/OS — Quaternion Julia Workstation

QJ/OS is a browser-based interactive workstation for exploring quaternion Julia sets. It combines a WebGL2 ray-marched 3D view, 2D complex slices, live parameter controls, stereo viewing, and music-reactive scene and colour systems.

> **Status:** experimental personal project. The browser build is self-contained and has no third-party runtime dependencies. GPU performance and audio-capture behaviour vary by browser and hardware.

## Features

- **3D quaternion Julia renderer** using WebGL2 and a fragment-shader raymarcher.
- **2D slices** for inspecting complex cross-sections alongside the 3D viewport.
- **Live parameter workstation** for iteration count, bailout radius, quaternion constant, slice and camera controls.
- **Audio input** from a local audio file, captured browser-tab audio, or the built-in synth.
- **Audio-reactive scene director** with scene transitions, camera motion and beat-aware zoom accents.
- **Music-driven colours** in Audio Sync mode. The music palette is derived from bass, midrange, high-frequency energy and beat transients; manual Color Waves controls are bypassed while Audio Sync is active.
- **Procedural mode** for generating evolving scenes and palettes.
- **Stereo viewing**, presentation mode, CRT/ASCII/contour render styles, and a live performance HUD.
- **Persistent layouts and preferences** stored in the browser's `localStorage`.

## Requirements

- A modern desktop browser with **WebGL2** support. Chromium-based browsers (Chrome or Edge) are the primary target.
- Python 3 for the included local HTTP server launchers.
- A reasonably capable GPU for higher render scales and iteration counts.
- Audio capture requires explicit browser permission. Tab capture should be started from a secure context such as `localhost` and the user must select a tab/window and enable its audio when prompted.

There is no build step, bundler, framework, or package installation required to run the application.

## Run locally

### Windows

1. Install Python 3 if it is not already available.
2. Double-click `start_windows.bat`.
3. Opened page: <http://127.0.0.1:8765/>.

### macOS / Linux

```sh
./start_unix.sh
```

Then open <http://127.0.0.1:8765/> in your browser. Stop the server with `Ctrl+C`.

### Manual server start

From the repository root:

```sh
python3 -m http.server 8765 --bind 127.0.0.1
```

On Windows, `python -m http.server 8765 --bind 127.0.0.1` or `py -m http.server 8765 --bind 127.0.0.1` may be used depending on the Python installation.

## Development

The project intentionally stays browser-native:

```text
.
├── index.html             # Application shell and static UI markup
├── src/
│   ├── app.js             # WebGL, audio, interaction, state and UI logic
│   └── styles.css         # Workstation and viewport styling
├── docs/
│   └── ARCHITECTURE.md   # Code map and subsystem notes
├── start_windows.bat
├── start_unix.sh
├── package.json           # Convenience scripts only; no npm dependencies
└── README.md
```

The JavaScript is a single browser script rather than ES modules because the current application shares a large set of runtime state and event handlers. It has been formatted for readability, with the GLSL shader source formatted inside its template literals. The project does not need `npm install`.

### Validate JavaScript syntax

Node.js 18 or newer is only needed for this optional check:

```sh
npm run check
# or
node --check src/app.js
```

### Where to start reading

1. `src/app.js`: application startup, WebGL initialization and shader compilation.
2. Search for `const state` and `const specs`: central visual state and parameter definitions.
3. Search for `draw`: viewport rendering and stereo passes.
4. Search for `updateAudioDrivenState` and `advanceAudioScene`: music analysis and scene choreography.
5. Search for `audioSyncPaletteAt`: music-derived colour palette.
6. Search for `saveHudLayout` / `restoreHudLayout`: draggable HUD layout persistence.

More detail is in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Publish to GitHub

Create an empty repository on GitHub, then run these commands from this folder (replace the URL with your repository URL):

```sh
git init
git add .
git commit -m "Initial QJ/OS source release"
git branch -M main
git remote add origin https://github.com/YOUR-USERNAME/YOUR-REPOSITORY.git
git push -u origin main
```

The archive does not contain a Git history or remote configuration. No license is included; choose a license before inviting reuse of a public repository.

## Persistence and reset

The application stores user preferences and panel layouts in browser `localStorage`. This is scoped to the current browser profile and origin. Serving the project from a different port or hostname creates a separate storage namespace.

To reset the workstation's saved preferences, clear site data for `http://127.0.0.1:8765` in the browser. This also clears saved panel layouts and key bindings.

## Known limitations

- WebGL2 is required; there is no 2D or WebGL1 fallback for the main 3D renderer.
- GPU timing extensions are optional, so some performance HUD values may be unavailable on some systems.
- Browser tab capture depends on browser support, user permission and the capture source's audio-sharing setting.
- This project has not yet been packaged with automated cross-browser or visual regression tests.

## License

No license has been selected for this repository. Before making a public repository and inviting reuse, choose and add a license that reflects how you want the project to be used. Without a license, normal copyright restrictions apply.
