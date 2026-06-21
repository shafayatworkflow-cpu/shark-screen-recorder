/*
 * capture.js — full-page screenshot via the scroll-and-stitch technique.
 *
 * Injected on demand into the active tab. It measures the full scroll height,
 * temporarily hides sticky/fixed elements (so headers don't repeat down the
 * page), scrolls one viewport at a time, asks the background to
 * captureVisibleTab at each step (background enforces the ~2/sec rate limit),
 * and streams each slice + its y-offset back for stitching. Finally it restores
 * the page exactly as it was.
 *
 * Wrapped in an IIFE with a re-entrancy guard so repeated injection is safe.
 */
(() => {
  if (window.__sharkCapturing) return;
  window.__sharkCapturing = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const send = (msg) => chrome.runtime.sendMessage(msg);

  async function run() {
    const doc = document.documentElement;
    const body = document.body;

    // --- snapshot state we will restore later ---
    const orig = {
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      htmlOverflow: doc.style.overflow,
      bodyOverflow: body ? body.style.overflow : '',
      scrollBehavior: doc.style.scrollBehavior,
    };
    doc.style.scrollBehavior = 'auto'; // defeat smooth-scroll so steps are exact

    // --- dimensions (CSS pixels) ---
    const viewportH = window.innerHeight;
    const viewportW = window.innerWidth;
    const fullH = Math.max(
      doc.scrollHeight, body ? body.scrollHeight : 0,
      doc.offsetHeight, body ? body.offsetHeight : 0
    );
    const dpr = window.devicePixelRatio || 1;
    const captureId = 'fp-' + Date.now();

    await send({ type: 'FULLPAGE_INIT', captureId, meta: { width: viewportW, height: fullH, dpr } });

    // --- collect fixed/sticky elements so we can hide them after the 1st shot ---
    const fixedEls = [];
    document.querySelectorAll('*').forEach((el) => {
      const pos = getComputedStyle(el).position;
      if (pos === 'fixed' || pos === 'sticky') {
        fixedEls.push({ el, visibility: el.style.visibility });
      }
    });
    const hideFixed = () => fixedEls.forEach((f) => { f.el.style.visibility = 'hidden'; });
    const restoreFixed = () => fixedEls.forEach((f) => { f.el.style.visibility = f.visibility; });

    try {
      let y = 0;
      let first = true;
      // guard against infinite loops on pages that grow while scrolling
      let safety = Math.ceil(fullH / viewportH) + 4;

      while (y < fullH && safety-- > 0) {
        window.scrollTo(0, y);
        await nextFrame();
        await sleep(150); // let sticky elements settle / lazy content paint

        // Use the *actual* scroll position: at the bottom the page can't scroll
        // a full viewport, so the real offset is less than `y`. Drawing at the
        // real offset is what prevents missing/duplicated strips.
        const actualY = window.scrollY;

        const { dataUrl } = await send({ type: 'CAPTURE_TAB' });
        if (dataUrl) {
          await send({ type: 'FULLPAGE_SLICE', captureId, y: actualY, dataUrl });
        }

        if (first) { hideFixed(); first = false; }

        if (actualY + viewportH >= fullH) break; // reached the bottom
        y += viewportH;
      }
      await send({ type: 'FULLPAGE_DONE', captureId });
    } finally {
      // --- restore the page ---
      restoreFixed();
      doc.style.overflow = orig.htmlOverflow;
      if (body) body.style.overflow = orig.bodyOverflow;
      doc.style.scrollBehavior = orig.scrollBehavior;
      window.scrollTo(orig.scrollX, orig.scrollY);
      window.__sharkCapturing = false;
    }
  }

  run().catch((err) => {
    console.error('[shark capture]', err);
    window.__sharkCapturing = false;
  });
})();
