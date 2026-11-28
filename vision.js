// Observes the WAFlash canvas in screenshots. Coordinates are normalized to its CSS content box.
(() => {
  'use strict';

  const width = 480;
  const height = 300;
  const gameAspect = 825 / 600;
  const canvasSelector = '#waflashContainer > canvas#canvas.waflashCanvas';
  const playSelector = '#waflashContainer > #waflash-play-button-container > #waflash-play-button';
  const retryPoint = { x: 0.752, y: 0.155 };

  function discoverStage() {
    const element = document.querySelector(canvasSelector);
    if (!element || getComputedStyle(element).visibility !== 'visible') return null;
    const { left, top, width: canvasWidth, height: canvasHeight } = element.getBoundingClientRect();
    // WAFlash centers the game in the canvas and adds bars when its aspect changes.
    // Express every screen in the same 1.6:1 reference used by the pixel classifiers.
    const gameWidth = Math.min(canvasWidth, canvasHeight * gameAspect);
    const height = gameWidth / gameAspect;
    const width = height * 1.6;
    if (gameWidth < 260 || height < 185) return null;
    const rect = {
      left: left + (canvasWidth - width) / 2,
      top: top + (canvasHeight - height) / 2,
      width,
      height
    };
    return { element, rect, canvasRect: { left, top, width: canvasWidth, height: canvasHeight } };
  }

  function pointOn(element, x, y) {
    return element?.contains(document.elementFromPoint(x, y));
  }

  function playerButton() {
    const button = document.querySelector(playSelector);
    if (!button || getComputedStyle(button).visibility !== 'visible') return null;
    const rect = button.getBoundingClientRect();
    const point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    return pointOn(button, point.x, point.y) ? point : null;
  }

  function measureInk(pixels, left, top, right, bottom) {
    let count = 0;
    let minX = right;
    let maxX = left;
    let minY = bottom;
    let maxY = top;
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        const i = 4 * (y * width + x);
        if (pixels[i] >= 110 || pixels[i + 1] >= 110 || pixels[i + 2] >= 110) continue;
        count++;
        minX = Math.min(x, minX);
        maxX = Math.max(x, maxX);
        minY = Math.min(y, minY);
        maxY = Math.max(y, maxY);
      }
    }
    return { count, minX, maxX, minY, maxY };
  }

  function textAt(pixels, box, bounds, minInk) {
    const { count, minX, minY, maxX, maxY } = measureInk(pixels, ...box);
    return count >= minInk && [minX, minY, maxX, maxY].every((value, i) =>
      Math.abs(value - bounds[i]) <= 4
    );
  }

  function scene({ data }) {
    // The game's right-hand labels have distinct widths and a blank row between them.
    // The distance on the end screen grows leftward as more digits are displayed.
    if (textAt(data, [325, 38, 399, 55], [332, 43, 390, 50], 65) &&
        textAt(data, [338, 58, 381, 78], [347, 63, 372, 71], 28) &&
        measureInk(data, 330, 54, 397, 60).count < 8 &&
        measureInk(data, 117, 20, 313, 79).count > 450) {
      return 'over';
    }

    if (textAt(data, [49, 22, 313, 46], [56, 29, 174, 41], 390) &&
        textAt(data, [51, 87, 268, 108], [58, 94, 253, 103], 270) &&
        measureInk(data, 55, 47, 424, 78).count > 750) {
      return 'title';
    }

    const emptyBelow = measureInk(data, 50, 47, 404, 105).count < 16;
    if (emptyBelow && textAt(data, [50, 22, 318, 46], [56, 29, 306, 44], 530)) {
      return 'ready';
    }

    // The in-run distance is right-aligned on the "m". New digits extend left.
    const distance = measureInk(data, 28, 19, 137, 46);
    if (emptyBelow && distance.count > 52 && distance.minX >= 33 &&
        Math.abs(distance.maxX - 103) <= 5 && distance.minY >= 21 && distance.minY <= 28 &&
        measureInk(data, 137, 22, 403, 47).count < 16) {
      return 'walking';
    }

    return 'unknown';
  }

  function createTracker() {
    const firstX = 125;
    const lastX = 365;
    const firstY = 120;
    const lastY = 244;
    const mask = new Uint8Array(width * height);
    const queue = new Int32Array((lastX - firstX) * (lastY - firstY));
    const dark = (data, i) => data[i] < 75 && data[i + 1] < 75 && data[i + 2] < 75;

    function reject(rejected, previous, stage, rank, x, y) {
      rejected.counts[stage] = (rejected.counts[stage] || 0) + 1;
      const distance = previous ? Math.hypot(x - previous.x, y - previous.y) : Math.abs(x - .54);
      if (rank > rejected.rank || (rank === rejected.rank && distance < rejected.distance)) {
        Object.assign(rejected, { rank, stage, x, y, distance });
      }
    }

    function find({ data }, previous, recheck, diagnostics) {
      // Flood-fill the regions bounded by black outlines. The head has a small,
      // round interior with a dark eye. Background shapes and the body fail these checks.
      mask.fill(1);
      for (let y = firstY; y < lastY; y++) {
        for (let x = firstX; x < lastX; x++) {
          const index = y * width + x;
          mask[index] = dark(data, index * 4) ? 1 : 0;
        }
      }

      let best = null;
      let nearMiss = null, ambiguous = false;
      // Keep a representative of the furthest reached gate and count the
      // first failed gate for each candidate. Never probe later gates.
      const rejected = diagnostics ? { rank: -1, stage: 'no-candidate', counts: {} } : null;
      for (let y = firstY; y < lastY; y++) {
        for (let x = firstX; x < lastX; x++) {
          const seed = y * width + x;
          if (mask[seed]) continue;
          mask[seed] = 1;
          queue[0] = seed;
          let count = 1;
          let minX = x;
          let maxX = x;
          let maxY = y;

          for (let i = 0; i < count; i++) {
            const p = queue[i];
            const column = p % width;
            minX = Math.min(minX, column);
            maxX = Math.max(maxX, column);
            maxY = Math.max(maxY, (p - column) / width);
            if (!mask[p - 1]) { mask[p - 1] = 1; queue[count++] = p - 1; }
            if (!mask[p + 1]) { mask[p + 1] = 1; queue[count++] = p + 1; }
            if (!mask[p - width]) { mask[p - width] = 1; queue[count++] = p - width; }
            if (!mask[p + width]) { mask[p + width] = 1; queue[count++] = p + width; }
          }

          const w = maxX - minX + 1;
          const h = maxY - y + 1;
          if (w < 12 || w > 23 || h < 12 || h > 23 || w / h < 0.66 || w / h > 1.5 ||
              count < 140 || count > 380 || count / (w * h) < 0.58) {
            // Exclude broad background floods and tiny speckles from diagnostic
            // candidates. This window does not affect detection.
            if (rejected && w >= 8 && w <= 36 && h >= 8 && h <= 36 && count >= 60 && count <= 750) {
              reject(rejected, previous, 'outline', 0, (minX + maxX) / (2 * width), (y + maxY) / (2 * height));
            }
            continue;
          }

          const cx = (minX + maxX) / 2;
          const cy = (y + maxY) / 2;
          let eye = 0;
          for (let ey = Math.ceil(cy - h * 0.29); ey <= cy + h * 0.16; ey++) {
            for (let ex = Math.ceil(cx - w * 0.12); ex <= cx + w * 0.28; ex++) {
              if (dark(data, 4 * (ey * width + ex))) eye++;
            }
          }
          if (!eye || eye > 16) {
            if (rejected) reject(rejected, previous, 'eye', 1, cx / width, cy / height);
            continue;
          }

          const position = { x: cx / width, y: cy / height };
          if (position.y > 0.748) {
            if (rejected) reject(rejected, previous, 'vertical', 2, position.x, position.y);
            continue;
          }
          const shift = previous
            ? Math.hypot(position.x - previous.x, position.y - previous.y)
            : Math.abs(position.x - 0.54);
          const score = count / (w * h) - shift;
          if (previous && shift > 0.10) {
            if (rejected) reject(rejected, previous, 'movement', 3, position.x, position.y);
            if (recheck && shift <= 0.115) {
              ambiguous ||= !!nearMiss;
              nearMiss = { ...position, score };
            }
            continue;
          }
          if (!best || score > best.score) best = { ...position, score };
        }
      }
      if (best) return best;
      if (!ambiguous && nearMiss && recheck(nearMiss)) return nearMiss;
      if (diagnostics) {
        const sample = !ambiguous && nearMiss ? nearMiss : rejected;
        Object.assign(diagnostics, {
          headRejectStage: rejected.stage,
          headRejectCounts: Object.entries(rejected.counts).map(([stage, count]) => stage + ':' + count).join('|'),
          headCandidateX: sample.x, headCandidateY: sample.y,
          headCandidateShift: previous && sample.x !== undefined
            ? Math.hypot(sample.x - previous.x, sample.y - previous.y) : undefined,
          headBodyCheck: ambiguous ? 'ambiguous' : nearMiss
            ? diagnostics.headBodyCheck ?? 'rejected' : 'not-attempted'
        });
      }
      return null;
    }

    return { find };
  }

  globalThis.__storkAutopilotVision = {
    width, height, discoverStage, pointOn, playerButton, retryPoint, scene, createTracker
  };
})();
