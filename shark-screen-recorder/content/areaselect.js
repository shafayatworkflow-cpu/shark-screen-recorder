/*
 * areaselect.js — drag-to-select a region for a cropped screenshot.
 *
 * Injected on demand. Defines window.__sharkSelectArea() returning a Promise
 * that resolves to { x, y, w, h, dpr } in CSS pixels relative to the viewport
 * (which is what captureVisibleTab captures), or null if the user cancels.
 * The background then crops the captured PNG to this rect.
 */
(() => {
  window.__sharkSelectArea = function () {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.style.cssText =
        'position:fixed;inset:0;z-index:2147483647;cursor:crosshair;' +
        'background:rgba(15,23,42,0.35);';

      const box = document.createElement('div');
      box.style.cssText =
        'position:fixed;border:2px solid #10B981;background:rgba(16,185,129,0.12);' +
        'box-shadow:0 0 0 100000px rgba(15,23,42,0.35);display:none;pointer-events:none;';

      const hint = document.createElement('div');
      hint.textContent = 'Drag to select · Esc to cancel';
      hint.style.cssText =
        'position:fixed;top:14px;left:50%;transform:translateX(-50%);' +
        'background:#0F172A;color:#fff;font:600 13px -apple-system,sans-serif;' +
        'padding:8px 14px;border-radius:999px;z-index:2147483647;pointer-events:none;';

      overlay.appendChild(box);
      document.documentElement.appendChild(overlay);
      document.documentElement.appendChild(hint);

      let startX = 0, startY = 0, dragging = false;

      function cleanup() {
        overlay.remove();
        hint.remove();
        document.removeEventListener('keydown', onKey, true);
      }
      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); cleanup(); resolve(null); }
      }
      function pos(e, sx, sy) {
        const x = Math.min(e.clientX, sx);
        const y = Math.min(e.clientY, sy);
        const w = Math.abs(e.clientX - sx);
        const h = Math.abs(e.clientY - sy);
        return { x, y, w, h };
      }

      overlay.addEventListener('mousedown', (e) => {
        dragging = true;
        startX = e.clientX; startY = e.clientY;
        box.style.display = 'block';
        box.style.left = startX + 'px';
        box.style.top = startY + 'px';
        box.style.width = '0px';
        box.style.height = '0px';
      });
      overlay.addEventListener('mousemove', (e) => {
        if (!dragging) return;
        const r = pos(e, startX, startY);
        box.style.left = r.x + 'px';
        box.style.top = r.y + 'px';
        box.style.width = r.w + 'px';
        box.style.height = r.h + 'px';
      });
      overlay.addEventListener('mouseup', (e) => {
        if (!dragging) return;
        dragging = false;
        const r = pos(e, startX, startY);
        cleanup();
        if (r.w < 5 || r.h < 5) { resolve(null); return; } // treat as a cancel
        resolve({ x: r.x, y: r.y, w: r.w, h: r.h, dpr: window.devicePixelRatio || 1 });
      });

      document.addEventListener('keydown', onKey, true);
    });
  };
})();
