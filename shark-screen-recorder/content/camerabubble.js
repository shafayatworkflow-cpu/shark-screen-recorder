/*
 * camerabubble.js — draggable circular webcam overlay.
 *
 * Injected when the user enables the camera. Because it's a real <video>
 * element rendered on the page, it's captured naturally by screen/tab
 * recording — no canvas compositing needed for v1. (True compositing of the
 * bubble into the recorded video is a future enhancement.)
 */
(() => {
  if (window.__sharkBubbleLoaded) return;
  window.__sharkBubbleLoaded = true;

  let bubble, stream;

  async function show(deviceId) {
    if (bubble) return;
    bubble = document.createElement('div');
    bubble.id = 'shark-camera-bubble';
    const video = document.createElement('video');
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    bubble.appendChild(video);
    document.documentElement.appendChild(bubble);
    makeDraggable(bubble);

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { deviceId: deviceId ? { exact: deviceId } : undefined, width: 320, height: 320 },
        audio: false,
      });
      video.srcObject = stream;
    } catch (e) {
      console.error('[shark bubble]', e);
      remove();
    }
  }

  function remove() {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    if (bubble) bubble.remove();
    bubble = null;
  }

  function makeDraggable(el) {
    let sx, sy, ox, oy, drag = false;
    el.addEventListener('mousedown', (e) => {
      drag = true; el.classList.add('dragging');
      const r = el.getBoundingClientRect();
      sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!drag) return;
      el.style.left = (ox + e.clientX - sx) + 'px';
      el.style.top = (oy + e.clientY - sy) + 'px';
      el.style.bottom = 'auto';
    });
    window.addEventListener('mouseup', () => { drag = false; el.classList.remove('dragging'); });
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'SHOW_CAMERA_BUBBLE') show(msg.deviceId);
    else if (msg.type === 'HIDE_RECORDING_UI') remove();
  });
})();
