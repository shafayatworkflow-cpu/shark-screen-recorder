/*
 * preview.js — recorded video result page.
 *
 * Loads the WebM blob from IndexedDB (?id), plays it, and offers Download,
 * Re-record, Copy (best-effort), and a basic trim. The trim re-records the
 * in→out range in real time via <video>.captureStream() + MediaRecorder, which
 * keeps the implementation dependency-free; a frame-accurate / faster trim is a
 * future enhancement.
 */
const params = new URLSearchParams(location.search);
const id = params.get('id');

const $ = (s) => document.querySelector(s);
let blob = null;
let videoEl, duration = 0;

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, 2200);
}
function fmt(s) {
  s = Math.max(0, s || 0);
  const m = Math.floor(s / 60), ss = Math.floor(s % 60);
  return `${m}:${String(ss).padStart(2, '0')}`;
}
function stamp() {
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
function filename(ext) { return `Shark-recording-${stamp()}.${ext}`; }

function download(b, name) {
  const url = URL.createObjectURL(b);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function init() {
  let rec = null;
  try { rec = await SharkStore.get(id); } catch (_) {}
  if (!rec || !rec.blob) {
    $('#hint').textContent = 'Recording not found (it may have been discarded).';
    return;
  }
  blob = rec.blob;
  $('#hint').hidden = true;
  $('#player').hidden = false;

  videoEl = $('#video');
  videoEl.src = URL.createObjectURL(blob);
  videoEl.addEventListener('loadedmetadata', () => {
    // Some WebM recordings report Infinity duration until seeked; nudge it.
    if (videoEl.duration === Infinity || isNaN(videoEl.duration)) {
      videoEl.currentTime = 1e6;
      videoEl.addEventListener('timeupdate', function once() {
        videoEl.removeEventListener('timeupdate', once);
        videoEl.currentTime = 0;
        setupTrim(videoEl.duration);
      });
    } else {
      setupTrim(videoEl.duration);
    }
  });

  const sizeMB = (blob.size / 1048576).toFixed(1);
  $('#meta').textContent = `${sizeMB} MB · WebM`;

  $('#download').addEventListener('click', () => { download(blob, filename('webm')); toast('Saved'); });

  $('#copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'video/webm']: blob })]);
      toast('Copied to clipboard');
    } catch (e) {
      toast('Copying video isn’t supported here — use Download');
    }
  });

  $('#rerecord').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'STOP_RECORDING' }).catch(() => {});
    const { recorderConfig } = await chrome.storage.local.get('recorderConfig');
    const res = await chrome.runtime.sendMessage({
      type: 'START_RECORDING',
      config: recorderConfig || { source: 'screen', quality: 720 },
    }).catch((e) => ({ error: e.message }));
    if (res && res.error) toast('Could not start: ' + res.error);
    else window.close();
  });
}

function setupTrim(dur) {
  duration = dur || 0;
  const start = $('#trim-start'), end = $('#trim-end');
  start.max = end.max = String(duration);
  end.value = String(duration);
  $('#start-label').textContent = fmt(0);
  $('#end-label').textContent = fmt(duration);

  start.addEventListener('input', () => {
    if (Number(start.value) > Number(end.value)) start.value = end.value;
    $('#start-label').textContent = fmt(Number(start.value));
    videoEl.currentTime = Number(start.value);
  });
  end.addEventListener('input', () => {
    if (Number(end.value) < Number(start.value)) end.value = start.value;
    $('#end-label').textContent = fmt(Number(end.value));
  });

  $('#preview-trim').addEventListener('click', () => {
    videoEl.currentTime = Number(start.value);
    videoEl.play();
    const stopAt = Number(end.value);
    const watch = () => {
      if (videoEl.currentTime >= stopAt) { videoEl.pause(); return; }
      if (!videoEl.paused) requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
  });

  $('#download-trim').addEventListener('click', () => trimAndDownload(Number(start.value), Number(end.value)));
}

// Real-time re-record of the [from, to] range using captureStream.
async function trimAndDownload(from, to) {
  if (to - from < 0.2) { toast('Select a longer range'); return; }
  const btn = $('#download-trim');
  btn.disabled = true; btn.textContent = 'Trimming…';
  try {
    const stream = videoEl.captureStream();
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
      ? 'video/webm;codecs=vp9,opus' : 'video/webm';
    const rec = new MediaRecorder(stream, { mimeType: mime });
    const parts = [];
    rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    const done = new Promise((res) => { rec.onstop = res; });

    videoEl.currentTime = from;
    await new Promise((r) => { videoEl.onseeked = r; });
    rec.start();
    videoEl.play();

    await new Promise((resolve) => {
      const watch = () => {
        if (videoEl.currentTime >= to || videoEl.ended) { resolve(); return; }
        requestAnimationFrame(watch);
      };
      requestAnimationFrame(watch);
    });
    videoEl.pause();
    rec.stop();
    await done;

    download(new Blob(parts, { type: 'video/webm' }), filename('webm'));
    toast('Trimmed clip saved');
  } catch (e) {
    toast('Trim failed: ' + e.message);
  } finally {
    btn.disabled = false; btn.textContent = 'Download trimmed';
  }
}

init();
