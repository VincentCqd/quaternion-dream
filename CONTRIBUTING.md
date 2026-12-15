# Contributing

Thanks for taking an interest in QJ/OS.

## Before changing code

- Run the app from `http://localhost`: the scripts are ES modules, which browsers will not load from `file://`.
- Keep the application dependency-free unless a new dependency has a clear benefit.
- Preserve the browser-native startup path; there is currently no bundler or compilation stage.

## Code guidelines

- Use descriptive names for new state and helper functions.
- Put helpers that need no DOM, WebGL or shared state in `src/lib/` and cover them in `tests/`.
- Keep WebGL uniforms and their shader declarations synchronized.
- Keep parameter ranges in `specs` rather than duplicating bounds throughout the UI.
- Avoid resetting camera or scene state as a side effect of visibility/performance safeguards.
- Persist user-facing preferences through the existing `qjos.*` localStorage naming convention.
- Keep manual Color Waves and Audio Sync colour ownership separate.
- When changing scene motion, check both curated and procedural modes and test with music that has clear, sparse and irregular beats.

## Validation

```sh
npm run check
npm test
```

Then open the app in a WebGL2-capable browser and manually test the affected view, audio and presentation modes. Syntax validation does not replace GPU/audio runtime testing.

## Pull requests

Include a brief description of the behaviour change, how it was tested, and any known limitations. Screenshots or short recordings are helpful for visual changes.
