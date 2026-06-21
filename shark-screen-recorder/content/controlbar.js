/*
 * controlbar.js — draggable on-page recording controls.
 *
 * Injected during recording. Shows a timer plus Pause/Resume, Stop, Restart,
 * and Delete. Each button just messages the background, which forwards to the
 * offscreen recorder. Re-injection safe via a window guard.
 */
(() => {
  if (window.__sharkControlbarLoaded) return;
  window.__sharkControlbarLoaded = true;

  const SVG = {
    pause: '<svg class="fill"><rect x="6" y="5" width="4" height="14"/><rect x="14" y="5" width="4" height="14"/></svg>',
    play: '<svg class="fill"><path d="M8 5v14l11-7z"/></svg>',
    stop: '<svg class="fill"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
    restart: '<svg><path d="M4 12a8 8 0 1 0 2.3-5.6"/><path d="M4 4v4h4"/></svg>',
    trash: '<svg><path d="M5 7h14M9 7V5h6v2M7 7l1 12h8l1-12"/></svg>',
  };

  let bar, timeEl, pauseBtn;
  let seconds = 0, timerId = null, paused = false;

  function fmt(s) {
    const m = Math.floor(s / 60), ss = s % 60;
    return `${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  }
  function startTimer() {
    stopTimer();
    timerId = setInterval(() => { if (!paused) { seconds++; timeEl.textContent = fmt(seconds); } }, 1000);
  }
  function stopTimer() { if (timerId) clearInterval(timerId); timerId = null; }

  function build() {
    if (bar) return;
    bar = document.createElement('div');
    bar.id = 'shark-controlbar';
    bar.innerHTML = `
      <span class="sc-dot"></span>
      <span class="sc-time">00:00</span>
      <button class="sc-pause" title="Pause">${SVG.pause}</button>
      <button class="sc-restart" title="Restart">${SVG.restart}</button>
      <button class="sc-delete" title="Delete">${SVG.trash}</button>
      <button class="sc-stop" title="Stop">${SVG.stop}</button>`;
    document.documentElement.appendChild(bar);
    timeEl = bar.querySelector('.sc-time');
    pauseBtn = bar.querySelector('.sc-pause');

    pauseBtn.addEventListener('click', (e) => { e.stopPropagation(); togglePause(); });
    bar.querySelector('.sc-stop').addEventListener('click', (e) => { e.stopPropagation(); stop(); });
    bar.querySelector('.sc-restart').addEventListener('click', (e) => { e.stopPropagation(); restart(); });
    bar.querySelector('.sc-delete').addEventListener('click', (e) => { e.stopPropagation(); del(); });

    makeDraggable(bar);
    seconds = 0; paused = false;
    timeEl.textContent = '00:00';
    startTimer();
  }

  function togglePause() {
    paused = !paused;
    bar.classList.toggle('paused', paused);
    pauseBtn.innerHTML = paused ? SVG.play : SVG.pause;
    pauseBtn.title = paused ? 'Resume' : 'Pause';
    chrome.runtime.sendMessage({ type: paused ? 'CONTROLBAR_PAUSE' : 'CONTROLBAR_RESUME' });
  }
  function stop() { stopTimer(); chrome.runtime.sendMessage({ type: 'CONTROLBAR_STOP' }); remove(); }
  function restart() {
    seconds = 0; paused = false;
    bar.classList.remove('paused');
    pauseBtn.innerHTML = SVG.pause;
    timeEl.textContent = '00:00';
    chrome.runtime.sendMessage({ type: 'CONTROLBAR_RESTART' });
  }
  function del() {
    if (!confirm('Discard this recording?')) return;
    stopTimer();
    chrome.runtime.sendMessage({ type: 'CONTROLBAR_DELETE' });
    remove();
  }
  function remove() {
    stopTimer();
    if (bar) bar.remove();
    bar = null;
    const bubble = document.getElementById('shark-camera-bubble');
    if (bubble) bubble.remove();
  }

  function makeDraggable(el) {
    let sx, sy, ox, oy, drag = false;
    el.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return;
      drag = true; el.classList.add('dragging');
      const r = el.getBoundingClientRect();
      sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
      el.style.transform = 'none';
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
    if (msg.type === 'SHOW_CONTROLBAR') build();
    else if (msg.type === 'HIDE_RECORDING_UI') remove();
  });

  // The background injects then sends SHOW_CONTROLBAR; build immediately too in
  // case the message arrives before this listener is attached.
  build();
})();
