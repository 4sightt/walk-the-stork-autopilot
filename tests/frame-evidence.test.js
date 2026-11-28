'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const scope = { Blob, TextEncoder };
vm.runInNewContext(readFileSync(join(__dirname, '..', 'frame-evidence.js'), 'utf8'), scope);
const { createBuffer, archive, gameCrop } = scope.__storkAutopilotFrameEvidence;
const row = (t, fields) => ({ runId: 'run-a:1', t, screen: 'walking', mode: 'pose', event: 'frame', ...fields });
const tracked = { headX: .55, bodyX: .50, tracking: 'tracked', decisionReason: 'deadzone' };

test('selection keeps the jump and head-loss evidence through a long game-over verification', () => {
  const buffer = createBuffer();
  for (const r of [
    row(1000, tracked),
    row(1090, tracked),
    row(1180, { ...tracked, velocityFallback: 'jump' }),
    row(1270, { tracking: 'head-lost' }),
    row(1360, { headX: .60, tracking: 'reacquired' }),
    row(1450, { tracking: 'head-lost' }),
    ...Array.from({ length: 40 }, (_, i) => row(1540 + 90 * i, { screen: 'unknown' })),
    row(5200, { screen: 'over' }),
    row(5300, { screen: 'over', event: 'game-over' })
  ]) buffer.add(r, 'AA==', {});

  const { entries, events } = buffer.select();
  const times = role => Array.from(entries.filter(e => e.roles.includes(role)), e => e.row.t);
  assert.deepEqual(times('before-jump'), [1090]);
  assert.deepEqual(times('jump'), [1180]);
  assert.deepEqual(times('after-jump'), [1270]);
  assert.deepEqual(times('first-head-loss'), [1270]);
  assert.deepEqual(times('second-head-loss'), [1450]);
  assert.deepEqual(times('first-reacquisition'), [1360]);
  assert.deepEqual(times('last-valid-observation'), [1090]);
  assert.deepEqual(times('first-game-over'), [5200]);
  assert.deepEqual(times('confirmed-game-over'), [5300]);
  assert.ok(times('terminal-context').every(t => t >= 2800));
  assert.equal(entries.length, 12);
  assert.equal(events.headLost, 2);
});

test('the recent window expires at 2.5 seconds and evicts old sources within its byte budget', () => {
  const buffer = createBuffer();
  buffer.add(row(1000), 'AA==', {});
  buffer.add(row(3500), 'AA==', {});
  assert.equal(buffer.select().entries.length, 2);
  buffer.add(row(3501), 'AA==', {});
  assert.equal(buffer.select().entries.some(e => e.row.t === 1000), false);

  const source = 'A'.repeat(250 * 1024);
  for (let i = 0; i < 20; i++) buffer.add(row(3700 + i * 80), source, {});
  // The 6 MiB recent buffer can hold twelve 500 KiB sources.
  assert.equal(buffer.select().entries.length, 12);
  assert.equal(buffer.select().entries.at(-1).row.t, 4340);
  buffer.add(row(5300, { velocityFallback: 'jump' }), 'A'.repeat(1100 * 1024), {});
  const selection = buffer.select();
  assert.equal(selection.entries.some(e => e.row.t === 5300), false);
  assert.equal(selection.events.jump, 1);
  assert.equal(selection.events.sourceOverBudget, 1);
});

test('large game-over screenshots take priority while the earlier streamed evidence is still pinned', () => {
  const buffer = createBuffer();
  const stream = 'A'.repeat(200 * 1024);
  buffer.add(row(1000, tracked), stream, {});
  buffer.add(row(1090, { tracking: 'head-lost' }), stream, {});
  for (let i = 0; i < 16; i++) {
    buffer.add(row(1180 + 90 * i, { tracking: 'head-lost' }), stream, {});
  }
  const screenshot = 'A'.repeat(800 * 1024);
  buffer.add(row(2700, { screen: 'over', captureSource: 'screenshot' }), screenshot, {});
  buffer.add(row(2800, { screen: 'over', event: 'game-over', captureSource: 'screenshot' }), screenshot, {});
  const selected = buffer.select();
  assert.equal(selected.events.sourceOverBudget, 0);
  for (const [role, at] of [['last-valid-observation', 1000], ['first-head-loss', 1090],
    ['first-game-over', 2700], ['confirmed-game-over', 2800]]) {
    assert.equal(selected.entries.find(entry => entry.roles.includes(role))?.row.t, at);
  }
});

test('game crop keeps only fully in-bounds canvas pixels at the received resolution', () => {
  const geometry = {
    rect: { left: -10, top: 20.2, width: 160, height: 85 },
    canvasRect: { left: 12.2, top: -3, width: 105, height: 90 },
    viewport: { width: 140, height: 100 }
  };
  const bitmap = { width: 280, height: 200 };
  assert.deepEqual({ ...gameCrop(geometry, bitmap) }, { x: 25, y: 41, width: 209, height: 133 });
});

test('the ZIP stays below 3 MiB, prefers important images, and links each image to its exact CSV row', async () => {
  const entries = Array.from({ length: 13 }, (_, i) => ({
    row: row(1000 + i), roles: [i ? 'terminal-context' : 'jump']
  }));
  const csv = rows => rows.map(r => r.runId + ',' + r.t + ',' + r.event).join('\n');
  const blob = await archive({ entries, events: { jump: 1 } }, csv, entry => ({
    png: new Blob([new Uint8Array(entry.row.t === 1000 ? 1500000 : 700000)]),
    crop: { x: 10, y: 20, width: 100, height: 50 }, captureWidth: 200, captureHeight: 100
  }));
  assert.ok(blob.size <= 3 * 1024 * 1024);
  const bytes = Buffer.from(await blob.arrayBuffer());
  const files = new Map();
  let cursor = 0;
  while (bytes.readUInt32LE(cursor) === 0x04034b50) {
    const size = bytes.readUInt32LE(cursor + 18);
    const nameLength = bytes.readUInt16LE(cursor + 26);
    const name = bytes.toString('utf8', cursor + 30, cursor + 30 + nameLength);
    const start = cursor + 30 + nameLength;
    files.set(name, bytes.subarray(start, start + size));
    cursor = start + size;
  }
  const index = JSON.parse(files.get('index.json'));
  assert.equal(index.frames.length, 3);
  assert.equal(index.omitted.length, 9);
  assert.equal(index.frames[0].roles[0], 'jump');
  assert.deepEqual(index.frames[0].csvRow, { runId: 'run-a:1', t: 1000, event: 'frame' });
  assert.equal(files.get(index.frames[0].file).length, 1500000);
  assert.match(files.get('frames.csv').toString(), /^run-a:1,1000,frame/);
});
