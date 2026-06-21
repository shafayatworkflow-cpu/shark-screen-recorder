# Shark Screen Recorder & Screenshot

A free, 100% local Manifest V3 Chrome extension for **screen recording** and
**full-page screenshots**. No backend, no cloud, no accounts, no analytics, and
**no network requests of any kind** — everything runs in your browser.

- 🎥 **Recorder** — capture full screen, a tab, or camera-only, with optional
  microphone and a draggable circular webcam bubble. Saves a `.webm` file.
- 📸 **Screenshot** — custom area, visible viewport, or the headline feature:
  **full-page scroll-and-stitch** capture. Export PNG / JPG / PDF, copy to
  clipboard, or drag straight to your desktop.

## Load unpacked (development)

1. Open `chrome://extensions`.
2. Toggle **Developer mode** on (top-right).
3. Click **Load unpacked** and select the `shark-screen-recorder/` folder.
4. Pin the extension and click its icon to open the popup.

> Requires Chrome 116+ (for the Offscreen API used by recording).

## Keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| Start / stop recording | `Alt+Shift+R` |
| Full-page screenshot | `Alt+Shift+P` |

Customize at `chrome://extensions/shortcuts`.

## How it works (architecture)

```
manifest.json            MV3 config, permissions, commands
background.js            service worker — coordinator + screenshot stitching
offscreen.html/.js       hosts getUserMedia/getDisplayMedia + MediaRecorder
popup.html/.css/.js      the 2-tab popup (Record | Screenshot)
content/
  capture.js             full-page scroll + slice (injected on demand)
  areaselect.js          drag-to-select region
  controlbar.js/.css     floating recording controls (timer/pause/stop/…)
  camerabubble.js/.css   draggable webcam bubble
result/
  preview.html/.js       video preview + download + basic trim
  shot.html/.js          screenshot result + PNG/JPG/PDF export
lib/
  idb.js                 IndexedDB blob hand-off between contexts
  pdf.js                 tiny dependency-free JPEG→PDF writer
icons/                   original 16/32/48/128 art (+ generator script)
privacy.html             "collects no data" policy
```

**Why an offscreen document?** Service workers can't access media devices or run
`MediaRecorder`, so all recording happens in `offscreen.html`. The service
worker mints a tab stream id (`chrome.tabCapture.getMediaStreamId`) and the
offscreen doc turns it into a real stream.

**Why IndexedDB?** Recorded videos and stitched screenshots are too large to
pass through messaging, so we stash the `Blob` in IndexedDB (shared across all
extension pages) and the result tab reads it back.

**Full-page technique.** `content/capture.js` measures the page, hides
sticky/fixed elements after the first shot (so headers don't repeat), scrolls
one viewport at a time, and asks the background to `captureVisibleTab` at each
step (rate-limited to ~2/sec). Slices are stitched onto an `OffscreenCanvas`,
splitting into multiple images when a page exceeds the canvas height limit.

## Privacy

This extension collects no data. See `privacy.html`. There are no remote calls —
verify with DevTools → Network (it stays empty).

## Known limitations / v2 ideas

- Camera bubble is a real on-page element (captured naturally). True canvas
  compositing of the bubble into the video is a future enhancement.
- Trim re-records the selected range in real time; a frame-accurate/faster trim
  is planned.
- Annotation (arrow / rectangle / text / blur) on screenshots is a v2 feature.
- Full-page capture assumes the main document scrolls (window scroll). Pages
  that scroll inside a nested element are not yet handled.

## Regenerating icons

The icon art lives in `icons/icon.svg`. To regenerate the PNG sizes from it:

```bash
cd icons && node make-icons.js   # renders icon.svg via headless Chrome + sips
```
