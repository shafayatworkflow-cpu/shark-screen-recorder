# Shark Screen Recorder & Screenshot

A free, 100% local Manifest V3 Chrome extension for **screen recording** and
**full-page screenshots**. No backend, no cloud, no accounts, no analytics, and
no network requests of any kind.

🔒 Privacy policy: https://shafayatworkflow-cpu.github.io/shark-privacy-policy/

## Repository layout

```
shark-screen-recorder/   ← the extension source (load this unpacked)
store-assets/            ← Chrome Web Store listing copy, screenshots, promo art
CHANGELOG.md             ← version history
```

## Develop / load unpacked
1. Open `chrome://extensions`, enable **Developer mode**.
2. **Load unpacked** → select the `shark-screen-recorder/` folder.

Full developer docs (architecture, build order, the full-page capture technique)
are in [`shark-screen-recorder/README.md`](shark-screen-recorder/README.md).

## Release process
1. Bump `version` in `shark-screen-recorder/manifest.json`.
2. Update `CHANGELOG.md`.
3. From `shark-screen-recorder/`, zip the contents (manifest at the zip root) and
   upload to the Chrome Web Store Developer Dashboard.

## License
All original code and assets. © 2026.
