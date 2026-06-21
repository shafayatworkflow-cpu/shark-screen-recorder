/*
 * shot.js — screenshot result page with a simple annotation editor.
 *
 * Loads the captured blob(s) from IndexedDB (?id). When the capture is a single
 * image (the common case) it's drawn onto a <canvas> so the user can annotate
 * with rectangles and arrows, then export PNG / JPG / PDF, copy, or drag-to-save
 * with the annotations flattened in. Very tall full-page captures that were
 * split into multiple chunk images fall back to a read-only stacked view (no
 * editor) and export per chunk.
 */
const params = new URLSearchParams(location.search);
const id = params.get('id');

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));

let record = null;       // { blobs:[Blob], name, kind }
let single = false;      // true when there is exactly one image -> editable
let canvas, ctx, base;   // canvas + base ImageBitmap
let editing = false;
let tool = 'rect';
let color = '#EF4444';
const shapes = [];       // [{type,x1,y1,x2,y2,color,w}]

const COLORS = ['#EF4444', '#F59E0B', '#10B981', '#2563EB', '#0F172A', '#FFFFFF'];

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, 1800);
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// ---------------------------------------------------------------------------
// Load
// ---------------------------------------------------------------------------
async function init() {
  try { record = await SharkStore.get(id); } catch (_) {}
  if (!record || !record.blobs || !record.blobs.length) {
    $('#hint').textContent = 'Screenshot not found (it may have already been cleared).';
    return;
  }
  $('#hint').hidden = true;
  $('#drag-hint').hidden = false;
  $('#meta').textContent = `${record.name}${record.kind === 'fullpage' ? ' · full page' : ''}`;

  single = record.blobs.length === 1;
  if (single) await setupCanvas(record.blobs[0]);
  else setupStacked();

  bindExports();
  if (single) bindEditor();
  else $('#edit-toggle').hidden = true; // no editing for multi-chunk captures
}

// ---------------------------------------------------------------------------
// Single-image canvas (editable)
// ---------------------------------------------------------------------------
async function setupCanvas(blob) {
  base = await createImageBitmap(blob);
  canvas = $('#canvas');
  canvas.width = base.width;
  canvas.height = base.height;
  canvas.hidden = false;
  ctx = canvas.getContext('2d');
  redraw();

  canvas.draggable = true;
  canvas.addEventListener('dragstart', (e) => {
    // toDataURL is synchronous, so we can build the drag payload inline.
    const url = canvas.toDataURL('image/png');
    e.dataTransfer.setData('DownloadURL', `image/png:${record.name}.png:${url}`);
  });
}

function redraw(temp) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(base, 0, 0);
  const all = temp ? shapes.concat(temp) : shapes;
  all.forEach(drawShape);
}

function drawShape(s) {
  ctx.strokeStyle = s.color;
  ctx.lineWidth = s.w;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (s.type === 'rect') {
    ctx.strokeRect(
      Math.min(s.x1, s.x2), Math.min(s.y1, s.y2),
      Math.abs(s.x2 - s.x1), Math.abs(s.y2 - s.y1)
    );
  } else if (s.type === 'arrow') {
    const { x1, y1, x2, y2 } = s;
    ctx.beginPath();
    ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    const ang = Math.atan2(y2 - y1, x2 - x1);
    const head = Math.max(12, s.w * 4);
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - head * Math.cos(ang - Math.PI / 6), y2 - head * Math.sin(ang - Math.PI / 6));
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - head * Math.cos(ang + Math.PI / 6), y2 - head * Math.sin(ang + Math.PI / 6));
    ctx.stroke();
  }
}

// ---------------------------------------------------------------------------
// Editor interactions
// ---------------------------------------------------------------------------
function bindEditor() {
  // color swatches
  const wrap = $('#swatches');
  COLORS.forEach((c, i) => {
    const sw = document.createElement('button');
    sw.className = 'swatch' + (i === 0 ? ' active' : '');
    sw.style.background = c;
    sw.title = c;
    sw.addEventListener('click', () => {
      color = c;
      $$('.swatch').forEach((x) => x.classList.toggle('active', x === sw));
    });
    wrap.appendChild(sw);
  });

  $$('.tool[data-tool]').forEach((b) => {
    b.addEventListener('click', () => {
      tool = b.dataset.tool;
      $$('.tool[data-tool]').forEach((x) => x.classList.toggle('active', x === b));
    });
  });

  $('#edit-toggle').addEventListener('click', () => {
    editing = !editing;
    $('#editbar').hidden = !editing;
    $('#edit-toggle').setAttribute('aria-pressed', String(editing));
    canvas.classList.toggle('editing', editing);
  });

  $('#undo').addEventListener('click', () => { shapes.pop(); redraw(); });
  $('#clear').addEventListener('click', () => { shapes.length = 0; redraw(); });

  // drawing
  const lineW = () => Math.max(3, Math.round(canvas.width / 400));
  let drawing = false, start = null;
  const pt = (e) => {
    const r = canvas.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) * (canvas.width / r.width),
      y: (e.clientY - r.top) * (canvas.height / r.height),
    };
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (!editing) return;
    drawing = true;
    start = pt(e);
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    const p = pt(e);
    redraw({ type: tool, x1: start.x, y1: start.y, x2: p.x, y2: p.y, color, w: lineW() });
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!drawing) return;
    drawing = false;
    const p = pt(e);
    // ignore tiny accidental clicks
    if (Math.hypot(p.x - start.x, p.y - start.y) > 4) {
      shapes.push({ type: tool, x1: start.x, y1: start.y, x2: p.x, y2: p.y, color, w: lineW() });
    }
    redraw();
  });

  // keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'z') { e.preventDefault(); shapes.pop(); redraw(); return; }
    if (!editing) return;
    if (e.key === 'r') { tool = 'rect'; syncTool(); }
    if (e.key === 'a') { tool = 'arrow'; syncTool(); }
  });
  function syncTool() {
    $$('.tool[data-tool]').forEach((x) => x.classList.toggle('active', x.dataset.tool === tool));
  }
}

// ---------------------------------------------------------------------------
// Multi-chunk fallback (read-only)
// ---------------------------------------------------------------------------
function setupStacked() {
  const wrap = $('#image-wrap');
  record.blobs.forEach((blob, i) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.src = url;
    img.draggable = true;
    img.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('DownloadURL', `image/png:${record.name}-${i + 1}.png:${url}`);
    });
    wrap.appendChild(img);
  });
}

// ---------------------------------------------------------------------------
// Export (canvas when single, per-chunk blobs when multi)
// ---------------------------------------------------------------------------
function canvasBlob(type, q) {
  return new Promise((res) => canvas.toBlob(res, type, q));
}
async function toJpeg(source, quality = 0.92) {
  // source is a Blob (multi) or the canvas (single)
  let bmp, w, h;
  if (source instanceof HTMLCanvasElement) { bmp = source; w = source.width; h = source.height; }
  else { bmp = await createImageBitmap(source); w = bmp.width; h = bmp.height; }
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const cx = c.getContext('2d');
  cx.fillStyle = '#fff'; cx.fillRect(0, 0, w, h);
  cx.drawImage(bmp, 0, 0);
  const jpegBlob = await new Promise((r) => c.toBlob(r, 'image/jpeg', quality));
  const bytes = new Uint8Array(await jpegBlob.arrayBuffer());
  return { bytes, width: w, height: h, blob: jpegBlob };
}

function bindExports() {
  $('#png').addEventListener('click', async () => {
    if (single) download(await canvasBlob('image/png'), `${record.name}.png`);
    else record.blobs.forEach((b, i) => download(b, `${record.name}-${i + 1}.png`));
    toast('PNG saved');
  });

  $('#jpg').addEventListener('click', async () => {
    if (single) { const { blob } = await toJpeg(canvas); download(blob, `${record.name}.jpg`); }
    else for (let i = 0; i < record.blobs.length; i++) {
      const { blob } = await toJpeg(record.blobs[i]);
      download(blob, `${record.name}-${i + 1}.jpg`);
    }
    toast('JPG saved');
  });

  $('#pdf').addEventListener('click', async () => {
    $('#pdf').disabled = true;
    try {
      const pages = single ? [await toJpeg(canvas)] : [];
      if (!single) for (const b of record.blobs) pages.push(await toJpeg(b));
      download(SharkPDF.fromJpegPages(pages), `${record.name}.pdf`);
      toast('PDF saved');
    } catch (e) {
      toast('PDF failed: ' + e.message);
    } finally {
      $('#pdf').disabled = false;
    }
  });

  $('#copy').addEventListener('click', async () => {
    try {
      const blob = single ? await canvasBlob('image/png') : record.blobs[0];
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      toast(single ? 'Copied to clipboard' : 'Copied first section');
    } catch (e) {
      toast('Copy failed: ' + e.message);
    }
  });
}

init();
