/*
 * pdf.js — tiny, original, dependency-free PDF writer for image export.
 *
 * Why not bundle jsPDF: a hard constraint of this extension is "no external
 * APIs / no remote fetches", and we want to keep the package small and the
 * review trivial. We only need one thing — wrap one or more JPEG images, each
 * on its own page — so we emit minimal valid PDF by hand. JPEGs embed directly
 * via the DCTDecode filter (no re-encoding).
 *
 * Exposes window.SharkPDF.fromJpegPages([{bytes, width, height}, ...]) -> Blob.
 */
(function (global) {
  function buildPDF(pages) {
    const enc = new TextEncoder();
    const parts = [];   // array of Uint8Array
    const offsets = []; // byte offset of each object (1-indexed by object number)
    let length = 0;
    const push = (data) => {
      const u = typeof data === 'string' ? enc.encode(data) : data;
      parts.push(u);
      length += u.length;
    };
    const startObj = () => { offsets.push(length); };

    push('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

    // Object numbering plan:
    // 1 = Catalog, 2 = Pages, then per page: Page, Content, Image (3 objs each)
    const pageObjNums = [];
    let objNum = 3;
    pages.forEach(() => {
      pageObjNums.push({ page: objNum, content: objNum + 1, image: objNum + 2 });
      objNum += 3;
    });

    // 1: Catalog
    startObj();
    push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

    // 2: Pages
    startObj();
    const kids = pageObjNums.map((p) => `${p.page} 0 R`).join(' ');
    push(`2 0 obj\n<< /Type /Pages /Count ${pages.length} /Kids [${kids}] >>\nendobj\n`);

    // per-page objects
    pages.forEach((pg, i) => {
      const o = pageObjNums[i];
      const w = pg.width, h = pg.height;

      // Page
      startObj();
      push(
        `${o.page} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] ` +
        `/Resources << /XObject << /Im0 ${o.image} 0 R >> >> /Contents ${o.content} 0 R >>\nendobj\n`
      );

      // Content stream: scale unit square to page size and draw the image.
      const content = `q\n${w} 0 0 ${h} 0 0 cm\n/Im0 Do\nQ\n`;
      startObj();
      push(`${o.content} 0 obj\n<< /Length ${content.length} >>\nstream\n`);
      push(content);
      push('endstream\nendobj\n');

      // Image XObject (JPEG embedded directly via DCTDecode)
      startObj();
      push(
        `${o.image} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.bytes.length} >>\nstream\n`
      );
      push(pg.bytes);
      push('\nendstream\nendobj\n');
    });

    // xref
    const xrefStart = length;
    const total = offsets.length + 1; // +1 for the free object 0
    let xref = `xref\n0 ${total}\n0000000000 65535 f \n`;
    offsets.forEach((off) => {
      xref += String(off).padStart(10, '0') + ' 00000 n \n';
    });
    push(xref);
    push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`);

    // concat
    const out = new Uint8Array(length);
    let pos = 0;
    parts.forEach((p) => { out.set(p, pos); pos += p.length; });
    return out;
  }

  global.SharkPDF = {
    fromJpegPages(pages) {
      return new Blob([buildPDF(pages)], { type: 'application/pdf' });
    },
  };
})(typeof self !== 'undefined' ? self : this);
