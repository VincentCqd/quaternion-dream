# Contributing

Thanks for taking an interest in QJ/OS.

## Before changing code

- Run the app from `http://localhost` rather than relying on `file://`, especially when working on tab-audio capture.
- Keep the application dependency-free unless a new dependency has a clear benefit.
- Preserve the browser-native startup path; there is currently no bundler or compilation stage.

## Code guidelines

- Use descriptive names for new state and helper functions.
- Keep WebGL uniforms and their shader declarations synchronized.
- Keep parameter ranges in `specs` rather than duplicating bounds throughout the UI.
- Avoid resetting camera or scene state as a side effect of visibility/performance safeguards.
- Persist user-facing preferences through the existing `qjos.*` localStorage naming convention.
- Keep manual Color Waves and Audio Sync colour ownership separate.
- When changing scene motion, check both curated and procedural modes and test with music that has clear, sparse and irregular beats.

## Validation

```sh
npm run check
```

To also run the headless smoke test (page loads, WebGL2 shaders compile, the fractal view draws), the same one CI runs on every push and pull request:

```sh
npm ci
npx playwright install chromium
npm test
```

Then open the app in a WebGL2-capable browser and manually test the affected view, audio and presentation modes. Syntax validation does not replace GPU/audio runtime testing.

## Pull requests

Include a brief description of the behaviour change, how it was tested, and any known limitations. Screenshots or short recordings are helpful for visual changes.
