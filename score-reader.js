// Conservative, image-only score reader. Never treats an uncertain crop as a verified distance.
(() => {
  'use strict';
  const W = 480, H = 300;
  const glyphs = {
    0:['01110','10001','10011','10101','11001','10001','01110'],
    1:['00100','01100','00100','00100','00100','00100','01110'],
    2:['01110','10001','00001','00010','00100','01000','11111'],
    3:['11110','00001','00001','01110','00001','00001','11110'],
    4:['00010','00110','01010','10010','11111','00010','00010'],
    5:['11111','10000','10000','11110','00001','00001','11110'],
    6:['00110','01000','10000','11110','10001','10001','01110'],
    7:['11111','00001','00010','00100','01000','01000','01000'],
    8:['01110','10001','10001','01110','10001','10001','01110'],
    9:['01110','10001','10001','01111','00001','00010','11100']
  };
  // Sample continuous shapes at the same relative grid positions; a strict
  // margin prevents guessing when two digits look almost identical.
  const positions = Array.from({ length: 7 }, (_, y) =>
    Array.from({ length: 5 }, (_, x) => [x, y])).flat();
  function features(bits, box, threshold = 0.56) {
    const values = [];
    for (const [x, y] of positions) {
      let count = 0, dark = 0;
      for (let yy = 0; yy < 3; yy++) for (let xx = 0; xx < 3; xx++) {
        const px = Math.min(box.x1 - 1, Math.floor(box.x0 + (x + (xx + .5) / 3) * (box.x1 - box.x0) / 5));
        const py = Math.min(box.y1 - 1, Math.floor(box.y0 + (y + (yy + .5) / 3) * (box.y1 - box.y0) / 7));
        count++;
        if (bits[py * W + px]) dark++;
      }
      values.push(dark / count >= threshold ? 1 : 0);
    }
    return values;
  }
  const reference = Object.entries(glyphs).map(([digit, rows]) => {
    // Connected components are cropped to their visible ink, so '1' must
    // not retain the empty side columns from its nominal 5x7 bitmap.
    const occupied = [];
    for (let y = 0; y < rows.length; y++) for (let x = 0; x < 5; x++)
      if (rows[y][x] === '1') occupied.push(x);
    const left = Math.min(...occupied), right = Math.max(...occupied) + 1;
    const bits = positions.map(([x, y]) => {
      const gx = Math.min(right - 1, left + Math.floor((x + .5) * (right - left) / 5));
      return Number(rows[y][gx]);
    });
    return { digit, bits };
  });

  function components(pixels) {
    const dark = new Uint8Array(W * H);
    // Results text is in the white upper-left strip; avoid the fallen bird.
    // A pixel is black only when all RGB channels are dark.
    for (let y = 9; y < 143; y++) for (let x = 0; x < 320; x++) {
      const index = y * W + x, p = index * 4;
      if (pixels[p] < 115 && pixels[p + 1] < 115 && pixels[p + 2] < 115) dark[index] = 1;
    }
    const seen = new Uint8Array(W * H), queue = new Int32Array(W * 143);
    const found = [];
    for (let y = 9; y < 143; y++) for (let x = 0; x < 320; x++) {
      const root = y * W + x;
      if (!dark[root] || seen[root]) continue;
      let first = 0, last = 1, ink = 0;
      let x0 = x, x1 = x, y0 = y, y1 = y;
      queue[0] = root; seen[root] = 1;
      while (first < last) {
        const at = queue[first++], cx = at % W, cy = Math.floor(at / W);
        ink++; x0 = Math.min(x0, cx); x1 = Math.max(x1, cx);
        y0 = Math.min(y0, cy); y1 = Math.max(y1, cy);
        for (let yy = Math.max(9, cy - 1); yy <= Math.min(142, cy + 1); yy++)
          for (let xx = Math.max(0, cx - 1); xx <= Math.min(319, cx + 1); xx++) {
            const next = yy * W + xx;
            if (dark[next] && !seen[next]) { seen[next] = 1; queue[last++] = next; }
          }
      }
      if (ink >= 22 && x1 - x0 >= 3 && y1 - y0 >= 10)
        found.push({ x0, x1: x1 + 1, y0, y1: y1 + 1, ink,
          width: x1 - x0 + 1, height: y1 - y0 + 1 });
    }
    return { dark, found: found.sort((a, b) => a.x0 - b.x0) };
  }

  let fontReference;
  function referenceDigits() {
    if (fontReference) return fontReference;
    fontReference = reference.slice();
    // The Flash score is normally rendered with smooth sans-serif strokes.
    // Generate font candidates using the same Chrome Canvas engine as the
    // captured pixels, while retaining the portable 5x7 fallback for tests.
    if (typeof document === 'undefined' || !document.createElement) return fontReference;
    try {
      const sample = document.createElement('canvas');
      sample.width = W;
      sample.height = H;
      const ctx = sample.getContext('2d', { willReadFrequently: true });
      if (!ctx) return fontReference;
      for (const family of ['Arial', 'Tahoma', 'Verdana', 'sans-serif']) {
        for (const digit of Object.keys(glyphs)) {
          ctx.fillStyle = 'white';
          ctx.fillRect(0, 0, W, H);
          ctx.font = 'normal 96px ' + family;
          ctx.textBaseline = 'alphabetic';
          ctx.fillStyle = 'black';
          ctx.fillText(digit, 30, 120);
          const { dark, found } = components(ctx.getImageData(0, 0, W, H).data);
          const box = found.find(c => c.height >= 45 && c.height <= 110 && c.x0 < 120);
          if (box) fontReference.push({ digit, bits: features(dark, box) });
        }
      }
    } catch (_) {
      // Unavailable Canvas glyph sampling must never interrupt a walk.
    }
    return fontReference;
  }

  function digitOf(dark, box) {
    const values = features(dark, box);
    const perDigit = new Map();
    for (const { digit, bits } of referenceDigits()) {
      const diff = values.reduce((score, value, i) => score + Math.abs(value - bits[i]), 0) / bits.length;
      if (diff < (perDigit.get(digit) ?? Infinity)) perDigit.set(digit, diff);
    }
    const ranked = [...perDigit].map(([digit, diff]) => ({ digit, diff }))
      .sort((a, b) => a.diff - b.diff);
    if (ranked[0].diff > .20 || ranked[1].diff - ranked[0].diff < .055) return null;
    return ranked[0];
  }

  function read(image) {
    if (!image?.data || image.data.length !== W * H * 4) return null;
    const { dark, found } = components(image.data);
    // The original game displays large decimal digits followed by a shorter
    // lowercase 'm'. Its right-hand retry/quit menu is excluded above.
    const ordered = found.filter(c => c.height >= 22 && c.height <= 125 && c.x1 <= 319);
    const groups = [];
    for (let i = 0; i < ordered.length; i++) {
      const first = ordered[i];
      if (first.height < 26) continue;
      // Never silently drop an earlier score digit and report a shorter score.
      if (ordered.some(c => c.x1 <= first.x0 && first.x0 - c.x1 <= 22 &&
          Math.abs(c.height - first.height) <= first.height * .23 &&
          Math.abs(c.y1 - first.y1) <= first.height * .23)) continue;
      let items = [first];
      for (let j = i + 1; j < ordered.length && items.length < 5; j++) {
        const c = ordered[j], previous = items[items.length - 1];
        if (c.x0 - previous.x1 > 22 || c.x0 <= previous.x0) break;
        if (Math.abs(c.height - first.height) > first.height * .23 ||
            Math.abs(c.y1 - first.y1) > first.height * .23) break;
        items.push(c);
      }
      // The suffix is smaller and to the right; requiring it stops a stray
      // menu or a partial set of digits becoming a fabricated score.
      if (items.length > 4) continue;
      const last = items[items.length - 1];
      const suffix = ordered.find(c => c.x0 >= last.x1 && c.x0 - last.x1 <= 24 &&
        c.height >= first.height * .28 && c.height <= first.height * .73 &&
        c.width >= c.height * .55 && c.width <= c.height * 1.55 &&
        c.y1 >= first.y0 + first.height * .48 && c.y0 < first.y1);
      if (!suffix) continue;
      const matches = items.map(box => digitOf(dark, box));
      if (matches.some(x => !x)) continue;
      const value = Number(matches.map(x => x.digit).join(''));
      const meanDifference = matches.reduce((a, x) => a + x.diff, 0) / matches.length;
      if (!Number.isInteger(value) || value < 0 || value > 100000 || meanDifference > .15) continue;
      groups.push({ distanceM: value, confidence: 1 - meanDifference, glyphs: items.length });
    }
    // A single plausible interpretation is required.
    const unique = [...new Set(groups.map(x => x.distanceM))];
    return unique.length === 1 ? groups[0] : null;
  }

  globalThis.__storkAutopilotScoreReader = { read };
})();
