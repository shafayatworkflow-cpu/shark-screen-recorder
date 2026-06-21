/*
 * background.js — MV3 service worker. The coordinator.
 *
 * Responsibilities:
 *  - Own the offscreen document lifecycle (recording lives there because
 *    service workers cannot access media devices / MediaRecorder).
 *  - Drive screenshot capture: rate-limited captureVisibleTab, stitching of
 *    full-page slices via OffscreenCanvas, and cropping for area selection.
 *  - Route messages between popup, content scripts, offscreen, and result tabs.
 *  - Handle keyboard commands.
 *
 * No network calls of any kind happen here or anywhere in this extension.
 */
importScripts('lib/idb.js');

const APP_NAME = 'Shark';
const OFFSCREEN_PATH = 'offscreen.html';

// ---------------------------------------------------------------------------
// Offscreen document management
// ---------------------------------------------------------------------------
let creatingOffscreen = null; // de-dupe concurrent creation

async function hasOffscreen() {
  // getContexts is the reliable way to detect an existing offscreen doc.
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
  });
  return contexts.length > 0;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  if (creatingOffscreen) { await creatingOffscreen; return; }
  creatingOffscreen = chrome.offscreen.createDocument({
    url: OFFSCREEN_PATH,
    reasons: ['USER_MEDIA', 'DISPLAY_MEDIA'],
    justification: 'Record screen/tab/camera audio and video with MediaRecorder.',
  });
  try { await creatingOffscreen; } finally { creatingOffscreen = null; }
}

// ---------------------------------------------------------------------------
// Recording state (mirrored from offscreen so the icon/badge can reflect it)
// ---------------------------------------------------------------------------
let recording = { active: false, tabId: null };

function setBadge(active) {
  chrome.action.setBadgeText({ text: active ? 'REC' : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#EF4444' });
}

async function startRecording(config) {
  await ensureOffscreen();

  // For tab capture we need a media stream id minted from the target tab.
  let streamId = null;
  if (config.source === 'tab') {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) throw new Error('No active tab to record.');
    config.tabId = tab.id;
    streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  recording.tabId = tab ? tab.id : null;

  // 1) Acquire media in the offscreen doc. For screen mode this is where the
  //    native source picker appears. The recorder is prepared but not started.
  const res = await chrome.runtime.sendMessage({
    target: 'offscreen', type: 'START', config, streamId,
  });
  if (res && res.error) {
    await cleanupRecordingUI();
    throw new Error(res.error);
  }

  // 2) 3-2-1 countdown on the page (best-effort; some pages block injection).
  if (tab) await runCountdown(tab.id).catch(() => {});

  // 3) Inject the on-page recording UI (control bar + optional camera bubble).
  if (tab) {
    await injectRecordingUI(tab.id, config).catch((e) =>
      console.warn('Recording UI injection skipped:', e.message)
    );
  }

  // 4) Actually start capturing.
  await chrome.runtime.sendMessage({ target: 'offscreen', type: 'BEGIN' });
  recording.active = true;
  setBadge(true);
  return { ok: true };
}

async function stopRecording() {
  if (!(await hasOffscreen())) return;
  await chrome.runtime.sendMessage({ target: 'offscreen', type: 'STOP' });
  // offscreen will reply with RECORDING_DONE once the blob is saved.
}

// Inject a self-contained 3-2-1 countdown overlay and resolve when it finishes.
async function runCountdown(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: () => new Promise((resolve) => {
      const o = document.createElement('div');
      o.style.cssText =
        'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;' +
        'justify-content:center;background:rgba(15,23,42,0.55);' +
        'font-family:-apple-system,sans-serif;pointer-events:none;';
      const n = document.createElement('div');
      n.style.cssText =
        'width:140px;height:140px;border-radius:50%;background:#fff;color:#0F172A;' +
        'display:flex;align-items:center;justify-content:center;font-size:72px;' +
        'font-weight:800;box-shadow:0 20px 60px rgba(0,0,0,0.4);';
      o.appendChild(n);
      document.documentElement.appendChild(o);
      let c = 3;
      n.textContent = c;
      const id = setInterval(() => {
        c--;
        if (c <= 0) { clearInterval(id); o.remove(); resolve(); }
        else n.textContent = c;
      }, 800);
    }),
  });
}

async function injectRecordingUI(tabId, config) {
  await chrome.scripting.insertCSS({
    target: { tabId },
    files: ['content/controlbar.css', 'content/camerabubble.css'],
  });
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content/controlbar.js'],
  });
  // The bubble overlay only makes sense for screen/tab recording; in
  // camera-only mode the webcam IS the recording, so skip it.
  if (config.cameraDeviceId && config.source !== 'camera') {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content/camerabubble.js'],
    });
    await chrome.tabs.sendMessage(tabId, {
      type: 'SHOW_CAMERA_BUBBLE',
      deviceId: config.cameraDeviceId,
    }).catch(() => {});
  }
  await chrome.tabs.sendMessage(tabId, { type: 'SHOW_CONTROLBAR', config }).catch(() => {});
}

async function cleanupRecordingUI() {
  recording.active = false;
  setBadge(false);
  if (recording.tabId != null) {
    await chrome.tabs.sendMessage(recording.tabId, { type: 'HIDE_RECORDING_UI' }).catch(() => {});
  }
  recording.tabId = null;
}

// ---------------------------------------------------------------------------
// Screenshots
// ---------------------------------------------------------------------------

// captureVisibleTab is rate-limited (~2 calls/sec). Serialize calls and keep
// a minimum gap so long pages don't trip MAX_CAPTURE_VISIBLE_TAB_CALLS errors.
const MIN_CAPTURE_GAP_MS = 550;
let lastCaptureAt = 0;
let captureChain = Promise.resolve();

function captureVisible(windowId) {
  captureChain = captureChain.then(async () => {
    const wait = MIN_CAPTURE_GAP_MS - (Date.now() - lastCaptureAt);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCaptureAt = Date.now();
    return chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
  });
  return captureChain;
}

async function dataUrlToBitmap(dataUrl) {
  const resp = await fetch(dataUrl);
  const blob = await resp.blob();
  return createImageBitmap(blob);
}

async function openResult(page, key) {
  await chrome.tabs.create({ url: chrome.runtime.getURL(`${page}?id=${key}`) });
}

function timestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// --- Visible viewport screenshot -------------------------------------------
async function screenshotVisible(tab) {
  const dataUrl = await captureVisible(tab.windowId);
  const resp = await fetch(dataUrl);
  const blob = await resp.blob();
  const key = `shot-${Date.now()}`;
  await SharkStore.put(key, {
    blobs: [blob],
    name: `${APP_NAME}-screenshot-${timestamp()}`,
    kind: 'visible',
  });
  await openResult('result/shot.html', key);
}

// --- Custom area screenshot ------------------------------------------------
async function screenshotArea(tab) {
  // areaselect.js draws an overlay and resolves with a CSS-pixel rect + dpr.
  const [{ result: rect }] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ['content/areaselect.js'],
  }).then(() =>
    chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => window.__sharkSelectArea(),
    })
  );
  if (!rect) return; // user cancelled

  // Let the overlay's removal actually paint before we grab the viewport.
  await new Promise((r) => setTimeout(r, 120));
  const dataUrl = await captureVisible(tab.windowId);
  const bmp = await dataUrlToBitmap(dataUrl);
  const dpr = rect.dpr || 1;
  const sx = Math.round(rect.x * dpr);
  const sy = Math.round(rect.y * dpr);
  const sw = Math.round(rect.w * dpr);
  const sh = Math.round(rect.h * dpr);
  const canvas = new OffscreenCanvas(sw, sh);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  const key = `shot-${Date.now()}`;
  await SharkStore.put(key, {
    blobs: [blob],
    name: `${APP_NAME}-screenshot-${timestamp()}`,
    kind: 'area',
  });
  await openResult('result/shot.html', key);
}

// --- Full-page screenshot (scroll + stitch) --------------------------------
// Content script collects slices and posts them here one at a time; we stitch
// onto one or more OffscreenCanvases (splitting when a page exceeds the canvas
// max dimension) and hand the result to the result tab.
const fullPageJobs = new Map(); // captureId -> { slices, meta, windowId }

async function screenshotFullPage(tab) {
  // capture.js auto-runs on injection and drives the loop via the
  // CAPTURE_TAB / FULLPAGE_* messages handled below.
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ['content/capture.js'],
  });
}

async function stitchFullPage(job) {
  const { meta, slices } = job;
  const dpr = meta.dpr || 1;
  const fullW = Math.round(meta.width * dpr);
  const fullH = Math.round(meta.height * dpr);

  // Canvas dimension safety: Chrome caps canvas around 32767px and total area.
  // Split the output vertically into chunks so very tall pages still work.
  const MAX_H = 16000;
  const chunks = [];
  for (let top = 0; top < fullH; top += MAX_H) {
    chunks.push({ top, height: Math.min(MAX_H, fullH - top) });
  }

  const blobs = [];
  for (const chunk of chunks) {
    const canvas = new OffscreenCanvas(fullW, chunk.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, fullW, chunk.height);
    for (const s of slices) {
      const sy = Math.round(s.y * dpr); // device-px top of this slice on full image
      const bmp = await dataUrlToBitmap(s.dataUrl);
      // draw only the part of the slice that falls inside this chunk
      const drawY = sy - chunk.top;
      ctx.drawImage(bmp, 0, drawY);
      bmp.close && bmp.close();
    }
    blobs.push(await canvas.convertToBlob({ type: 'image/png' }));
  }

  const key = `shot-${Date.now()}`;
  await SharkStore.put(key, {
    blobs,
    name: `${APP_NAME}-fullpage-${timestamp()}`,
    kind: 'fullpage',
  });
  await openResult('result/shot.html', key);
}

// ---------------------------------------------------------------------------
// Message routing
// ---------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      switch (msg.type) {
        // ----- from popup -----
        case 'START_RECORDING':
          sendResponse(await startRecording(msg.config));
          break;
        case 'STOP_RECORDING':
          await stopRecording();
          sendResponse({ ok: true });
          break;
        case 'TAKE_SCREENSHOT': {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          if (!tab) throw new Error('No active tab.');
          if (msg.mode === 'visible') await screenshotVisible(tab);
          else if (msg.mode === 'area') await screenshotArea(tab);
          else await screenshotFullPage(tab);
          sendResponse({ ok: true });
          break;
        }
        case 'GET_STATE':
          sendResponse({ recording: recording.active });
          break;

        // ----- from offscreen -----
        case 'RECORDING_DONE': {
          // offscreen saved the blob to IndexedDB under msg.key
          await cleanupRecordingUI();
          await openResult('result/preview.html', msg.key);
          // tear down offscreen to release devices
          if (await hasOffscreen()) await chrome.offscreen.closeDocument().catch(() => {});
          sendResponse({ ok: true });
          break;
        }
        case 'RECORDING_ERROR':
          await cleanupRecordingUI();
          if (await hasOffscreen()) await chrome.offscreen.closeDocument().catch(() => {});
          sendResponse({ ok: true });
          break;

        // ----- from content control bar -----
        case 'CONTROLBAR_STOP':
          await stopRecording();
          sendResponse({ ok: true });
          break;
        case 'CONTROLBAR_PAUSE':
          await chrome.runtime.sendMessage({ target: 'offscreen', type: 'PAUSE' });
          sendResponse({ ok: true });
          break;
        case 'CONTROLBAR_RESUME':
          await chrome.runtime.sendMessage({ target: 'offscreen', type: 'RESUME' });
          sendResponse({ ok: true });
          break;
        case 'CONTROLBAR_RESTART':
          await chrome.runtime.sendMessage({ target: 'offscreen', type: 'RESTART' });
          sendResponse({ ok: true });
          break;
        case 'CONTROLBAR_DELETE':
          await chrome.runtime.sendMessage({ target: 'offscreen', type: 'DELETE' });
          await cleanupRecordingUI();
          if (await hasOffscreen()) await chrome.offscreen.closeDocument().catch(() => {});
          sendResponse({ ok: true });
          break;

        // ----- from capture.js (full-page) -----
        case 'CAPTURE_TAB': {
          const dataUrl = await captureVisible(sender.tab.windowId);
          sendResponse({ dataUrl });
          break;
        }
        case 'FULLPAGE_INIT':
          fullPageJobs.set(msg.captureId, { meta: msg.meta, slices: [] });
          sendResponse({ ok: true });
          break;
        case 'FULLPAGE_SLICE': {
          const job = fullPageJobs.get(msg.captureId);
          if (job) job.slices.push({ y: msg.y, dataUrl: msg.dataUrl });
          sendResponse({ ok: true });
          break;
        }
        case 'FULLPAGE_DONE': {
          const job = fullPageJobs.get(msg.captureId);
          fullPageJobs.delete(msg.captureId);
          if (job) await stitchFullPage(job);
          sendResponse({ ok: true });
          break;
        }

        default:
          sendResponse({ ok: false, error: 'Unknown message: ' + msg.type });
      }
    } catch (err) {
      console.error('[background]', msg.type, err);
      sendResponse({ ok: false, error: err.message });
    }
  })();
  return true; // keep the channel open for async sendResponse
});

// ---------------------------------------------------------------------------
// Keyboard commands
// ---------------------------------------------------------------------------
chrome.commands.onCommand.addListener(async (command) => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (command === 'toggle-recording') {
      if (recording.active) {
        await stopRecording();
      } else {
        // Use last-saved config (or defaults) for the hotkey path.
        const { recorderConfig } = await chrome.storage.local.get('recorderConfig');
        await startRecording(recorderConfig || { source: 'screen', quality: 720 });
      }
    } else if (command === 'full-page-screenshot') {
      if (tab) await screenshotFullPage(tab);
    }
  } catch (e) {
    console.error('[command]', command, e);
  }
});
