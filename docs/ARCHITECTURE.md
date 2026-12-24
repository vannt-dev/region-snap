# Architecture

Region Snap deliberately uses plain JavaScript and Chrome Manifest V3 APIs. There is no runtime
framework or bundler, which keeps the Store package auditable. Most of the package's size (about
8.4 MiB of 8.5) is the bundled text recognition.

## Runtime boundaries

- `shared.js` is the communication contract. Add message names, selection states, command mappings,
  and default shortcuts here before using them in another context. It also owns the settings
  contract: the defaults, `normalizeSettings` and `buildFileName`. Every reader of stored settings
  goes through `normalizeSettings`.
- `background.js` owns Chrome-only operations: active-tab validation, on-demand injection, command
  routing, visible-tab capture, and the offscreen document for text from an image: it opens
  `ocr.html` when a read starts, lets reads take turns, and closes it after the last one. It also
  decodes QR codes itself, with jsQR copied into `vendor/jsqr/` by the build, on an
  `OffscreenCanvas`, and opens a decoded link only after checking it is `http` or `https` again.
  The last region each tab captured is kept in `chrome.storage.session` for the recapture command.
- `qr-code.js` holds the QR helpers the worker uses: the decoding call, the downscaling of huge
  regions, and which decoded text counts as a link and how its host is shown.
- `ocr-offscreen.js` runs in that offscreen document and reads a region's PNG with Tesseract.
  The worker, the WebAssembly cores and the English and Vietnamese models are copied from
  `node_modules` into `vendor/tesseract/` by the build (`VENDOR_FILES` in
  `scripts/project-config.mjs`); every path is passed explicitly, the build strips the library's
  CDN defaults and fails on any script address left, and the manifest's CSP adds only
  `'wasm-unsafe-eval'`. `ocr-text.js` holds what the desktop app shares with it: the languages,
  the upscaling of small regions and the clean-up of the recognised text.
- `geometry.js` contains pure rectangle and crop calculations. Keep DOM and Chrome APIs out of this
  module so it remains straightforward to unit test.
- `annotations.js` holds the marks' geometry and drawing, and `schedule.js` the timing of burst and
  capture-on-change shots. Both stay free of DOM and Chrome APIs; `schedule.js` takes its clock
  and timers as arguments.
- `sensitive.js` finds emails, phone numbers, card numbers, IP addresses and tokens in a string for
  Auto-hide. It only reads the text it is given: `content.js` walks the page and places the covers.
- `gif.js` encodes a burst's shots as an animated GIF (LZW and colour reduction written in the
  repo, no library, nothing remote). It stays free of DOM and Chrome APIs: `content.js` decodes
  one shot at a time onto a canvas and feeds the RGBA to the encoder's `frameSteps` generator,
  yielding to the page every few milliseconds. The encoder runs in the page's content script
  rather than the offscreen document, which would need every frame sent through the service
  worker as a message.
- `content.js` owns the selection lifecycle, overlay events, crop rendering, and local download. Its
  controller must remove every listener it creates when `destroy()` is called.
- `popup.js` only renders current state and sends commands. It does not inject scripts or capture tabs
  directly.
- `editor.js` runs the editor page, which opens an image file or a pasted or dropped image and
  loads `content.js` beside it: `openImage` on the controller puts the overlay's marking tools
  over the image and saves it whole at its own resolution, without capturing a tab.
- `options.js` is the only writer of `chrome.storage.local`. `content.js` reads the settings at
  capture time and falls back to the defaults when storage is unavailable.
- `overlay.css` and `popup.css` contain their respective visual systems. Shared visual values use the
  `--rs-*` naming convention.

## Adding a feature

1. Extend the contract in `shared.js` if a new context-to-context message or state is needed.
2. Put pure calculations in `geometry.js` and add unit tests first.
3. Keep privileged Chrome API calls in `background.js`.
4. Add user-facing text to every `_locales/*/messages.json` file instead of hardcoding it.
5. Add new runtime files to `RUNTIME_FILES` in `scripts/project-config.mjs`.
6. Run `npm run ci`, `npm run smoke`, and `npm run package:store`.

## Adding a locale

Copy `_locales/en/messages.json` to a valid Chrome locale directory and translate only the `message`
values. Validation enforces identical keys and non-empty messages across every locale directory.

## Release invariant

`dist/` and the Store ZIP contain only files listed by `RUNTIME_FILES`. Tests, documentation,
dependencies, and source maps cannot enter a release accidentally. The manifest and package version
must remain aligned.
