/*
 * popup.js — the 2-tab popup (Record | Screenshot).
 *
 * Keeps a small config object, persists it to chrome.storage.local (so the
 * Alt+Shift+R hotkey can reuse the last settings), enumerates camera/mic
 * devices on demand, shows a live mic level bar, and dispatches the actual
 * work to the background service worker.
 */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const state = {
  source: 'screen',        // 'screen' | 'tab' | 'camera'
  cameraDeviceId: null,    // null = no camera bubble
  micDeviceId: null,       // null = no microphone
  quality: 720,            // 720 | 1080
  shotMode: 'full',        // 'area' | 'visible' | 'full'
};

let micMeterStream = null;
let micMeterRAF = null;
let camLabel = 'No camera'; // remembered camera label for the Camera row

// The Camera row controls the webcam *bubble*, which only makes sense for
// screen/tab recording. In "Camera only" mode the webcam IS the recording, so
// we auto-use a camera and disable the redundant row.
function applySourceUI() {
  const camRow = $('#row-camera');
  const camOnly = state.source === 'camera';
  camRow.classList.toggle('disabled', camOnly);
  if (camOnly) {
    $('#camera-value').textContent = state.cameraDeviceId ? camLabel : 'Default camera';
    $('#cam-ic').classList.remove('off');
  } else {
    $('#camera-value').textContent = state.cameraDeviceId ? camLabel : 'No camera';
    $('#cam-ic').classList.toggle('off', !state.cameraDeviceId);
  }
}

function updateMicHint() {
  const noMic = !state.micDeviceId;
  $('#mic-hint').hidden = !noMic;           // subtle hint under Start button
  const badge = $('#mic-badge');            // red badge on the mic row
  badge.textContent = 'No microphone selected';
  badge.hidden = !noMic;
  $('#row-mic').classList.toggle('no-mic', noMic);
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------
(async function init() {
  const saved = await chrome.storage.local.get('recorderConfig');
  if (saved.recorderConfig) Object.assign(state, saved.recorderConfig);
  reflectState();
  bindTabs();
  bindRecorder();
  bindScreenshot();
  bindMisc();
})();

function persist() {
  chrome.storage.local.set({
    recorderConfig: {
      source: state.source,
      cameraDeviceId: state.cameraDeviceId,
      micDeviceId: state.micDeviceId,
      quality: state.quality,
    },
  });
}

// ---------------------------------------------------------------------------
// Tab switching
// ---------------------------------------------------------------------------
function bindTabs() {
  $('#seg-record').addEventListener('click', () => switchTab('record'));
  $('#seg-shot').addEventListener('click', () => switchTab('shot'));
}
function switchTab(which) {
  const rec = which === 'record';
  $('#seg-record').classList.toggle('active', rec);
  $('#seg-shot').classList.toggle('active', !rec);
  $('#seg-record').setAttribute('aria-selected', String(rec));
  $('#seg-shot').setAttribute('aria-selected', String(!rec));
  $('#screen-record').hidden = !rec;
  $('#screen-shot').hidden = rec;
  if (!rec) stopMicMeter(); // free the mic when leaving the recorder tab
}

// ---------------------------------------------------------------------------
// Recorder controls
// ---------------------------------------------------------------------------
function bindRecorder() {
  // Source menu
  toggleMenuOn('#row-source', '#menu-source');
  $$('#menu-source .menu-item').forEach((it) => {
    it.addEventListener('click', () => {
      state.source = it.dataset.source;
      $$('#menu-source .menu-item').forEach((m) => m.classList.toggle('active', m === it));
      $('#source-value').textContent = it.textContent;
      $('#menu-source').hidden = true;
      applySourceUI();
      persist();
    });
  });

  // Camera row -> populate + toggle device menu
  $('#row-camera').addEventListener('click', async () => {
    const menu = $('#menu-camera');
    if (!menu.hidden) { menu.hidden = true; return; }
    await populateDevices('videoinput', menu, (deviceId, label) => {
      state.cameraDeviceId = deviceId;
      camLabel = deviceId ? label : 'No camera';
      applySourceUI();
      menu.hidden = true;
      persist();
    }, 'No camera');
    closeOtherMenus(menu);
    menu.hidden = false;
  });

  // Mic row -> populate + toggle device menu; also start meter when chosen
  $('#row-mic').addEventListener('click', async () => {
    const menu = $('#menu-mic');
    if (!menu.hidden) { menu.hidden = true; return; }
    await populateDevices('audioinput', menu, async (deviceId, label) => {
      state.micDeviceId = deviceId;
      $('#mic-value').textContent = deviceId ? label : 'No microphone';
      $('#mic-badge').hidden = true;
      menu.hidden = true;
      updateMicHint();
      persist();
      if (deviceId) startMicMeter(deviceId); else stopMicMeter();
    }, 'No microphone');
    closeOtherMenus(menu);
    menu.hidden = false;
  });

  // Quality
  $$('#quality-seg .qbtn').forEach((b) => {
    b.addEventListener('click', () => {
      state.quality = Number(b.dataset.q);
      $$('#quality-seg .qbtn').forEach((x) => x.classList.toggle('active', x === b));
      persist();
    });
  });

  // Start
  $('#btn-start').addEventListener('click', startRecording);
}

function toggleMenuOn(rowSel, menuSel) {
  $(rowSel).addEventListener('click', () => {
    const m = $(menuSel);
    const willOpen = m.hidden;
    closeOtherMenus(m);
    m.hidden = !willOpen;
  });
}
function closeOtherMenus(except) {
  $$('.menu').forEach((m) => { if (m !== except) m.hidden = true; });
}

// Enumerate devices. Requesting a one-time stream grants label access; we stop
// it immediately. If permission is denied we still show a generic default.
async function populateDevices(kind, menuEl, onPick, noneLabel) {
  menuEl.innerHTML = '';
  // "None" option first
  const none = document.createElement('button');
  none.className = 'menu-item';
  none.textContent = noneLabel;
  none.addEventListener('click', () => onPick(null, noneLabel));
  menuEl.appendChild(none);

  let devices = [];
  try {
    const constraint = kind === 'videoinput' ? { video: true } : { audio: true };
    const tmp = await navigator.mediaDevices.getUserMedia(constraint);
    tmp.getTracks().forEach((t) => t.stop());
    devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === kind);
  } catch (e) {
    const err = document.createElement('div');
    err.className = 'menu-item';
    err.style.color = '#EF4444';
    err.textContent = 'Permission denied';
    menuEl.appendChild(err);
    if (kind === 'audioinput') { const b = $('#mic-badge'); b.textContent = 'Mic error'; b.hidden = false; }
    return;
  }

  devices.forEach((d, i) => {
    const b = document.createElement('button');
    b.className = 'menu-item';
    b.textContent = d.label || `${kind === 'videoinput' ? 'Camera' : 'Microphone'} ${i + 1}`;
    b.addEventListener('click', () => onPick(d.deviceId, b.textContent));
    menuEl.appendChild(b);
  });
}

// Live mic level meter -------------------------------------------------------
async function startMicMeter(deviceId) {
  stopMicMeter();
  try {
    micMeterStream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: { exact: deviceId } },
    });
    const ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(micMeterStream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    src.connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);
    const fill = $('#mic-level');
    const tick = () => {
      analyser.getByteTimeDomainData(data);
      let peak = 0;
      for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i] - 128));
      const pct = Math.min(100, (peak / 128) * 100 * 1.6);
      fill.style.width = pct + '%';
      micMeterRAF = requestAnimationFrame(tick);
    };
    tick();
    $('#mic-badge').hidden = true;
  } catch (e) {
    const b = $('#mic-badge'); b.textContent = 'Mic error'; b.hidden = false; // real device error
  }
}
function stopMicMeter() {
  if (micMeterRAF) cancelAnimationFrame(micMeterRAF);
  micMeterRAF = null;
  if (micMeterStream) micMeterStream.getTracks().forEach((t) => t.stop());
  micMeterStream = null;
  const fill = $('#mic-level');
  if (fill) fill.style.width = '0%';
}

async function startRecording() {
  const btn = $('#btn-start');
  btn.disabled = true;
  btn.textContent = 'Starting…';
  stopMicMeter();
  persist();
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'START_RECORDING',
      config: {
        source: state.source,
        cameraDeviceId: state.cameraDeviceId,
        micDeviceId: state.micDeviceId,
        quality: state.quality,
      },
    });
    if (res && res.error) throw new Error(res.error);
    window.close(); // recording is now driven by the on-page control bar
  } catch (e) {
    btn.disabled = false;
    btn.textContent = 'Start recording';
    alert('Could not start recording: ' + e.message);
  }
}

// ---------------------------------------------------------------------------
// Screenshot controls
// ---------------------------------------------------------------------------
const SHOT_LABEL = { area: 'Select area', visible: 'Capture full-screen', full: 'Capture full page' };
function bindScreenshot() {
  $$('.shotcard').forEach((card) => {
    card.addEventListener('click', () => {
      state.shotMode = card.dataset.shot;
      $$('.shotcard').forEach((c) => c.classList.toggle('selected', c === card));
      $('#btn-shot').textContent = SHOT_LABEL[state.shotMode];
    });
  });
  $('#btn-shot').addEventListener('click', async () => {
    const btn = $('#btn-shot');
    btn.disabled = true;
    try {
      await chrome.runtime.sendMessage({ type: 'TAKE_SCREENSHOT', mode: state.shotMode });
      window.close();
    } catch (e) {
      btn.disabled = false;
      alert('Screenshot failed: ' + e.message);
    }
  });
}

// ---------------------------------------------------------------------------
// Misc UI (close, shortcuts, settings)
// ---------------------------------------------------------------------------
function bindMisc() {
  $('#btn-close').addEventListener('click', () => window.close());
  const openShort = () => { $('#shortcuts-panel').hidden = false; };
  $('#btn-shortcuts').addEventListener('click', openShort);
  $('#btn-shortcuts2').addEventListener('click', openShort);
  $('#btn-shortcuts-close').addEventListener('click', () => { $('#shortcuts-panel').hidden = true; });
  $('#btn-settings').addEventListener('click', () => {
    chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  });
  // click-away closes dropdown menus
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.row') && !e.target.closest('.menu')) closeOtherMenus(null);
  }, true);
}

// ---------------------------------------------------------------------------
// Reflect persisted state into the UI on open
// ---------------------------------------------------------------------------
function reflectState() {
  // source
  $$('#menu-source .menu-item').forEach((m) => m.classList.toggle('active', m.dataset.source === state.source));
  const srcLabel = { screen: 'Full screen', tab: 'Current tab', camera: 'Camera only' }[state.source];
  $('#source-value').textContent = srcLabel;
  // camera
  camLabel = state.cameraDeviceId ? 'Camera on' : 'No camera';
  applySourceUI();
  // mic
  $('#mic-value').textContent = state.micDeviceId ? 'Microphone on' : 'No microphone';
  updateMicHint();
  // quality
  $$('#quality-seg .qbtn').forEach((b) => b.classList.toggle('active', Number(b.dataset.q) === state.quality));
  // shot
  $$('.shotcard').forEach((c) => c.classList.toggle('selected', c.dataset.shot === state.shotMode));
  $('#btn-shot').textContent = SHOT_LABEL[state.shotMode];
}
