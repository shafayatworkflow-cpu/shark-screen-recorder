/*
 * offscreen.js — hosts getUserMedia / getDisplayMedia + MediaRecorder.
 *
 * The service worker (background.js) sends START with a config describing the
 * source (tab/screen/camera), optional mic + camera device ids, and quality.
 * We acquire the right MediaStream, mix audio if needed, record with
 * MediaRecorder (vp9/opus, falling back to vp8), and on stop write the WebM
 * blob to IndexedDB and tell the background to open the preview tab.
 *
 * Audio mixing note: a WebM from MediaRecorder carries a single audio track,
 * so when we have BOTH captured system/tab audio AND a microphone we mix them
 * with the Web Audio API into one track. Camera-bubble compositing is done by
 * injecting a real <video> element on the page (see camerabubble.js); true
 * canvas compositing of the bubble into the video is a future enhancement.
 */

let mediaRecorder = null;
let chunks = [];
let activeStream = null;
let micStream = null;
let audioCtx = null;
let lastConfig = null;
let lastStreamId = null;
let discard = false; // set when user chooses Delete

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== 'offscreen') return; // ignore messages meant for others
  (async () => {
    try {
      switch (msg.type) {
        case 'START':
          await prepare(msg.config, msg.streamId);
          sendResponse({ ok: true });
          break;
        case 'BEGIN':
          begin();
          sendResponse({ ok: true });
          break;
        case 'STOP':
          stop();
          sendResponse({ ok: true });
          break;
        case 'PAUSE':
          if (mediaRecorder && mediaRecorder.state === 'recording') mediaRecorder.pause();
          sendResponse({ ok: true });
          break;
        case 'RESUME':
          if (mediaRecorder && mediaRecorder.state === 'paused') mediaRecorder.resume();
          sendResponse({ ok: true });
          break;
        case 'RESTART':
          await restart();
          sendResponse({ ok: true });
          break;
        case 'DELETE':
          discard = true;
          stop();
          sendResponse({ ok: true });
          break;
        default:
          sendResponse({ ok: false });
      }
    } catch (err) {
      console.error('[offscreen]', err);
      teardown();
      chrome.runtime.sendMessage({ type: 'RECORDING_ERROR', error: err.message });
      sendResponse({ error: err.message });
    }
  })();
  return true;
});

function pickMimeType() {
  const candidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  return candidates.find((t) => MediaRecorder.isTypeSupported(t)) || 'video/webm';
}

function qualityConstraints(quality) {
  // height-based; width follows the source aspect ratio
  const h = quality === 1080 ? 1080 : 720;
  return { height: { ideal: h }, frameRate: { ideal: 30 } };
}

async function getVideoStream(config, streamId) {
  const vc = qualityConstraints(config.quality);

  if (config.source === 'tab') {
    // chromeMediaSource:'tab' uses the id minted by the service worker.
    return navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId },
      },
      video: {
        mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId },
      },
    });
  }

  if (config.source === 'camera') {
    return navigator.mediaDevices.getUserMedia({
      video: { ...vc, deviceId: config.cameraDeviceId ? { exact: config.cameraDeviceId } : undefined },
      audio: false,
    });
  }

  // source === 'screen': let the user pick the screen/window/tab to share.
  return navigator.mediaDevices.getDisplayMedia({
    video: { ...vc },
    audio: true, // capture system/tab audio when the picker allows it
  });
}

// prepare() acquires the media (this is where the screen picker appears) and
// builds the MediaRecorder, but does NOT start it yet — so the 3-2-1 countdown
// can run in between without being recorded. begin() actually starts capture.
async function prepare(config, streamId) {
  lastConfig = config;
  lastStreamId = streamId;
  discard = false;
  chunks = [];

  const videoStream = await getVideoStream(config, streamId);
  activeStream = videoStream;

  // If the user stops sharing via Chrome's native bar, finalize the recording.
  videoStream.getVideoTracks().forEach((t) => {
    t.addEventListener('ended', () => stop());
  });

  // Microphone (separate device) — optional.
  if (config.micDeviceId) {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: { exact: config.micDeviceId }, echoCancellation: true, noiseSuppression: true },
      video: false,
    });
  }

  // Build the final stream: video track(s) + a single (possibly mixed) audio track.
  const finalStream = new MediaStream();
  videoStream.getVideoTracks().forEach((t) => finalStream.addTrack(t));

  const systemAudio = videoStream.getAudioTracks();
  const micAudio = micStream ? micStream.getAudioTracks() : [];

  if (systemAudio.length && micAudio.length) {
    // Mix system + mic into one track via Web Audio.
    audioCtx = new AudioContext();
    const dest = audioCtx.createMediaStreamDestination();
    audioCtx.createMediaStreamSource(new MediaStream(systemAudio)).connect(dest);
    audioCtx.createMediaStreamSource(new MediaStream(micAudio)).connect(dest);
    dest.stream.getAudioTracks().forEach((t) => finalStream.addTrack(t));
  } else if (micAudio.length) {
    micAudio.forEach((t) => finalStream.addTrack(t));
  } else if (systemAudio.length) {
    systemAudio.forEach((t) => finalStream.addTrack(t));
  }

  const mimeType = pickMimeType();
  mediaRecorder = new MediaRecorder(finalStream, {
    mimeType,
    videoBitsPerSecond: config.quality === 1080 ? 5_000_000 : 2_500_000,
  });
  mediaRecorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  mediaRecorder.onstop = onStop;
}

function begin() {
  if (mediaRecorder && mediaRecorder.state === 'inactive') {
    mediaRecorder.start(1000); // gather data in 1s timeslices
  }
}

async function onStop() {
  const mimeType = mediaRecorder ? mediaRecorder.mimeType : 'video/webm';
  const wasDiscard = discard;
  const blob = new Blob(chunks, { type: 'video/webm' });
  teardownStreams();

  if (wasDiscard) {
    chrome.runtime.sendMessage({ type: 'RECORDING_ERROR', error: 'deleted' });
    return;
  }

  const key = `rec-${Date.now()}`;
  await SharkStore.put(key, { blob, mimeType, kind: 'recording' });
  chrome.runtime.sendMessage({ type: 'RECORDING_DONE', key });
}

function stop() {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.stop();
  }
}

async function restart() {
  // Drop current data and start a fresh recording with the same config.
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    discard = true;
    mediaRecorder.onstop = null; // suppress the save path
    mediaRecorder.stop();
  }
  teardownStreams();
  discard = false;
  await prepare(lastConfig, lastStreamId);
  begin();
}

function teardownStreams() {
  [activeStream, micStream].forEach((s) => {
    if (s) s.getTracks().forEach((t) => t.stop());
  });
  activeStream = null;
  micStream = null;
  if (audioCtx) { audioCtx.close().catch(() => {}); audioCtx = null; }
}

function teardown() {
  try { stop(); } catch (_) {}
  teardownStreams();
}
