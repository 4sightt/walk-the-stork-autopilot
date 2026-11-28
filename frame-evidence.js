(() => {
  'use strict';

  const maxAgeMs = 2500;
  const maxRecentFrames = 48;
  const maxRecentBytes = 6 * 1024 * 1024;
  // Full scene-check captures can be larger than the reduced-width stream.
  const maxSourceBytes = 2 * 1024 * 1024; // Budget for two bytes per base64 character.
  const maxImages = 12;
  const maxExportBytes = 3 * 1024 * 1024;

  function createBuffer() {
    const recent = [];
    let recentBytes = 0;
    let jump, loss, recovering, lastGood, firstOver, confirmedOver;
    const events = { jump: 0, headLost: 0, reacquired: 0, confirmedGameOver: 0, sourceOverBudget: 0 };
    const good = entry => entry.row.screen === 'walking' && entry.row.velocityFallback !== 'jump' && Number.isFinite(entry.row.headX) &&
      (entry.row.mode === 'head' || Number.isFinite(entry.row.bodyX));

    function add(row, source, geometry) {
      if (row.velocityFallback === 'jump') events.jump++;
      if (row.tracking === 'head-lost') events.headLost++;
      if (row.tracking === 'reacquired') events.reacquired++;
      if (row.event === 'game-over') events.confirmedGameOver++;
      const at = row.observedAt ?? row.t;
      const size = source.length * 2;
      const fits = size <= maxSourceBytes;
      while (recent.length && (recent[0].at < at - maxAgeMs ||
          (fits && (recent.length >= maxRecentFrames || recentBytes + size > maxRecentBytes)))) {
        recentBytes -= recent.shift().size;
      }
      if (!fits) {
        events.sourceOverBudget++;
        return;
      }

      const entry = { row, source, geometry, at, size };
      const previous = recent.at(-1);
      if (jump && !jump.after) jump.after = entry;
      if (row.velocityFallback === 'jump') jump = { before: previous, frame: entry };

      if (row.tracking === 'head-lost') {
        if (!recovering) {
          loss = { before: recent.filter(good).slice(-2), first: entry };
          recovering = true;
        } else if (!loss.second) loss.second = entry;
      }
      if (recovering && row.tracking === 'reacquired' && !loss.reacquired) loss.reacquired = entry;
      if (row.decisionReason) recovering = false;

      if (row.screen === 'over') firstOver ??= entry;
      else firstOver = undefined;
      if (row.event === 'game-over') confirmedOver = entry;
      if (good(entry)) lastGood = entry;

      recent.push(entry);
      recentBytes += size;
    }

    function select() {
      // Pins survive a long detour through unclassified/over frames. There can
      // be at most three jump, five loss, one last-valid and two over pins.
      const selected = new Map();
      function keep(entry, role) {
        if (!entry) return;
        if (selected.has(entry)) selected.get(entry).push(role);
        else if (selected.size < maxImages) selected.set(entry, [role]);
      }
      keep(confirmedOver, 'confirmed-game-over');
      keep(jump?.frame, 'jump');
      keep(jump?.before, 'before-jump');
      keep(jump?.after, 'after-jump');
      keep(loss?.first, 'first-head-loss');
      keep(firstOver, 'first-game-over');
      keep(lastGood, 'last-valid-observation');
      keep(loss?.reacquired, 'first-reacquisition');
      keep(loss?.second, 'second-head-loss');
      for (const entry of loss?.before ?? []) keep(entry, 'before-head-loss');
      for (const entry of [...recent].reverse()) keep(entry, 'terminal-context');
      return { entries: [...selected].map(([entry, roles]) => ({ ...entry, roles })), events: { ...events } };
    }

    return { add, select };
  }

  function gameCrop(geometry, bitmap) {
    const { rect, canvasRect, viewport } = geometry;
    const sx = bitmap.width / viewport.width;
    const sy = bitmap.height / viewport.height;
    const x = Math.max(0, Math.ceil(Math.max(rect.left, canvasRect.left) * sx));
    const y = Math.max(0, Math.ceil(Math.max(rect.top, canvasRect.top) * sy));
    const right = Math.min(bitmap.width, Math.floor(Math.min(rect.left + rect.width, canvasRect.left + canvasRect.width) * sx));
    const bottom = Math.min(bitmap.height, Math.floor(Math.min(rect.top + rect.height, canvasRect.top + canvasRect.height) * sy));
    if (!(right > x && bottom > y)) throw new Error('Game area is outside the capture');
    return { x, y, width: right - x, height: bottom - y };
  }

  async function cropPng(entry) {
    const bytes = Uint8Array.from(atob(entry.source), char => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
    try {
      const crop = gameCrop(entry.geometry, bitmap);
      const canvas = document.createElement('canvas');
      canvas.width = crop.width;
      canvas.height = crop.height;
      canvas.getContext('2d').drawImage(bitmap, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
      const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!png) throw new Error('Could not encode the game area');
      return { png, crop, captureWidth: bitmap.width, captureHeight: bitmap.height };
    } finally {
      bitmap.close();
    }
  }

  // The files are already compressed (PNG). ZIP store mode keeps their pixels
  // intact and makes it possible to download all evidence with a single click.
  function zip(files) {
    const local = [], directory = [];
    let offset = 0, directorySize = 0;
    for (const { name, data } of files) {
      const filename = new TextEncoder().encode(name);
      let crc = 0xffffffff;
      for (const byte of data) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
      }
      crc ^= 0xffffffff;
      const header = new DataView(new ArrayBuffer(30));
      header.setUint32(0, 0x04034b50, true);
      header.setUint16(4, 20, true);
      header.setUint16(12, 33, true); // 1980-01-01 DOS date.
      header.setUint32(14, crc, true);
      header.setUint32(18, data.length, true);
      header.setUint32(22, data.length, true);
      header.setUint16(26, filename.length, true);
      local.push(header.buffer, filename, data);

      const record = new DataView(new ArrayBuffer(46));
      record.setUint32(0, 0x02014b50, true);
      record.setUint16(4, 20, true);
      new Uint8Array(record.buffer).set(new Uint8Array(header.buffer, 4, 26), 6);
      record.setUint32(42, offset, true);
      directory.push(record.buffer, filename);
      directorySize += record.byteLength + filename.length;
      offset += header.byteLength + filename.length + data.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, directorySize, true);
    end.setUint32(16, offset, true);
    return new Blob([...local, ...directory, end.buffer], { type: 'application/zip' });
  }

  async function archive({ entries, events }, csv, crop = cropPng) {
    const images = [], omitted = [];
    let remaining = maxExportBytes - 64 * 1024; // Allow for metadata and ZIP headers.
    for (const entry of entries.slice(0, maxImages)) {
      const { row, roles } = entry;
      const csvRow = { runId: row.runId, t: row.t, event: row.event };
      try {
        const { png, crop: bounds, captureWidth, captureHeight } = await crop(entry);
        if (png.size > remaining) {
          omitted.push({ csvRow, roles, reason: 'size-limit' });
          continue;
        }
        remaining -= png.size;
        images.push({ row, csvRow, roles, bounds, captureWidth, captureHeight, png });
      } catch {
        omitted.push({ csvRow, roles, reason: 'crop-failed' });
      }
    }
    if (!images.length) throw new Error('내보낼 수 있는 게임 프레임이 없습니다.');
    const files = [], metadata = [];
    images.sort((a, b) => a.row.t - b.row.t);
    for (const [index, { row, png, ...image }] of images.entries()) {
      const file = 'frame-' + String(index + 1).padStart(2, '0') + '.png';
      files.push({ name: file, data: new Uint8Array(await png.arrayBuffer()) });
      metadata.push({
        ...image, file, observedAt: row.observedAt ?? row.t, captureSource: row.captureSource,
        screen: row.screen, tracking: row.tracking, poseTracking: row.poseTracking,
        velocityFallback: row.velocityFallback, signal: row.signal,
        headX: row.headX, headY: row.headY, bodyX: row.bodyX, bodyY: row.bodyY,
        action: row.action, decisionReason: row.decisionReason
      });
    }
    const encoder = new TextEncoder();
    files.push({ name: 'index.json', data: encoder.encode(JSON.stringify({ version: 1, events, frames: metadata, omitted }, null, 2)) });
    files.push({ name: 'frames.csv', data: encoder.encode(csv(images.map(image => image.row))) });
    const result = zip(files);
    if (result.size > maxExportBytes) throw new Error('프레임 파일이 3MiB 한도를 초과했습니다.');
    return result;
  }

  globalThis.__storkAutopilotFrameEvidence = { createBuffer, archive, gameCrop };
})();
