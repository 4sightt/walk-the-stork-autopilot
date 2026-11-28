'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(file) {
  const scope = {};
  vm.runInNewContext(readFileSync(path.join(__dirname, '..', file), 'utf8'), scope, { filename: file });
  return scope;
}
const reader = load('score-reader.js').__storkAutopilotScoreReader;
const metrics = load('run-metrics.js').__storkAutopilotRunMetrics;
const records = load('run-log.js').__storkAutopilotRunLog;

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
function image(distance, options = {}) {
  const w = 480, h = 300, data = new Uint8ClampedArray(w * h * 4).fill(255);
  const black = (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = (y * w + x) * 4;
    data[i] = data[i+1] = data[i+2] = 0;
  };
  let x = 30;
  for (const digit of String(distance)) {
    const rows = glyphs[digit];
    const scale = 7;
    for (let y = 0; y < 7; y++) for (let col = 0; col < 5; col++)
      if (rows[y][col] === '1') for (let dy = 0; dy < scale; dy++)
        for (let dx = 0; dx < scale; dx++) black(x + col * scale + dx, 30 + y * scale + dy);
    x += 44;
  }
  if (!options.noSuffix) for (let y = 54; y < 76; y++)
    for (let dx = 0; dx < 23; dx++)
      if (dx < 4 || dx > 8 && dx < 12 || dx >= 18 || y < 58)
        black(x + dx, y);
  return { data };
}

test('score reader recognizes isolated integer digits and rejects missing suffix', () => {
  for (const distance of [9, 27, 140, 226]) {
    const result = reader.read(image(distance));
    assert.equal(result?.distanceM, distance, 'score ' + distance);
  }
  assert.equal(reader.read(image(140, { noSuffix: true })), null);
  assert.equal(reader.read({ data: new Uint8ClampedArray(480 * 300 * 4).fill(255) }), null);
  assert.equal(reader.read(null), null);
});

test('summary metrics keep a bounded tail and separate observed hold errors', () => {
  const recorder = metrics.create();
  for (let t = 0; t < 40; t++) {
    recorder.addFrame({
      screen: 'walking', t, tracking: t === 1 ? 'head-lost' : t === 2 ? 'reacquired' : 'tracked',
      poseTracking: t === 3 ? 'lost' : 'tracked',
      decisionReason: t === 4 ? 'cooldown' : undefined,
      velocityFallback: t === 5 ? 'jump' : undefined,
      headRechecked: t === 6,
      frameIntervalMs: t === 7 ? 421 : 84,
      pulseId: t + 1, requestedPulseMs: 35,
      keyDownEventAt: 1000 + t * 100, keyUpEventAt: 1000 + t * 100 + (t === 8 ? 52 : 35)
    });
  }
  recorder.addHeadRejection('eye');
  recorder.addHeadRejection('eye');
  recorder.addHeadRejection('movement');
  const result = recorder.summary();
  assert.equal(result.frames, 40);
  assert.equal(result.headMisses, 1);
  assert.equal(result.headReacquires, 1);
  assert.equal(result.reversalsBlocked, 1);
  assert.equal(result.velocityJumps, 1);
  assert.equal(result.headRechecks, 1);
  assert.equal(result.pulseCount, 40);
  assert.equal(result.overshoot10ms, 1);
  assert.equal(result.maxGapMs, 421);
  assert.deepEqual(JSON.parse(JSON.stringify(result.headRejectStages)),
    { eye: 2, movement: 1 });
  assert.equal(result.tail.length, 40);
  assert.ok(JSON.stringify(result).length < 13000);
});

test('verified auto distances count for best and manual corrections remain possible', async () => {
  const entries = {};
  const storage = {
    async get(key) { return key == null ? structuredClone(entries) : { [key]: structuredClone(entries[key]) }; },
    async set(values) { Object.assign(entries, structuredClone(values)); }
  };
  const store = records.createStore(storage);
  await store.put({
    runId: 'auto:1', startedAt: 1000, endedAt: 2000, endType: 'confirmed_game_over',
    distanceKind: 'final', distanceM: 140, distanceStatus: 'auto_verified',
    metrics: { frames: 300, headMisses: 1 }
  });
  await store.put({
    runId: 'auto:2', startedAt: 3000, endedAt: 4000, endType: 'confirmed_game_over',
    distanceKind: 'final', distanceM: null, distanceStatus: 'unverified'
  });
  assert.equal(records.bestDistance(await store.list(new Set())), 140);
  await store.setDistance('auto:2', '145');
  assert.equal(records.bestDistance(await store.list(new Set())), 145);
  assert.match(records.csv(await store.list(new Set())), /auto_verified/);
  assert.match(records.csv(await store.list(new Set())), /headMisses/);
});

test('score crops have a byte budget without deleting compact records', async () => {
  const entries = {};
  const storage = {
    async get(key) { return key == null ? structuredClone(entries) : { [key]: structuredClone(entries[key]) }; },
    async set(values) { Object.assign(entries, structuredClone(values)); }
  };
  const store = records.createStore(storage);
  await store.put({ runId: 'r:1', startedAt: 1, scoreScreen: 'captured',
    evidence: 'data:image/png;base64,' + 'A'.repeat(83000) });
  const kept = (await store.list(new Set()))[0];
  assert.equal(kept.evidence, undefined);
  assert.equal(kept.scoreScreen, 'omitted_storage_limit');
  assert.equal(kept.runId, 'r:1');
});

test('focus event summary is bounded, independent of optional focus JSON export', () => {
  const listeners = () => ({ addListener() {} });
  const scope = {
    importScripts() {}, __storkAutopilotRunLog: records,
    chrome: {
      runtime: { onMessage: listeners() },
      debugger: { onDetach: listeners(), onEvent: listeners() },
      tabs: { onActivated: listeners(), onRemoved: listeners(), onUpdated: listeners() },
      windows: { onFocusChanged: listeners() }
    }
  };
  const backgroundSource = readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');
  vm.runInNewContext(backgroundSource +
    '\nglobalThis.__focusTest = { collectFocus, withFocusSummary };', scope);
  const { collectFocus, withFocusSummary } = scope.__focusTest;
  const focusSummary = {
    focusBlurs: 0, focusGains: 0, visibilityHidden: 0, tabSwitches: 0,
    windowSwitches: 0, debuggerLost: 0, events: []
  };
  const session = { persistRuns: true, round: { endType: 'in_progress' }, focusSummary };
  collectFocus(session, 'window.blur', { hasFocus: false, visibility: 'visible' }, 1000);
  collectFocus(session, 'window.focus', { hasFocus: true, visibility: 'visible' }, 2000);
  collectFocus(session, 'document.visibilitychange', { visibility: 'hidden' }, 3000);
  collectFocus(session, 'tabs.onActivated', { gameTab: false }, 4000);
  collectFocus(session, 'windows.onFocusChanged', { gameWindow: false }, 5000);
  collectFocus(session, 'debugger.onDetach', {}, 6000);
  for (let i = 0; i < 9; i++) collectFocus(session, 'window.blur', { hasFocus: false }, 7000 + i);
  const aggregate = JSON.parse(JSON.stringify(withFocusSummary(session, { frames: 100 })));
  assert.equal(aggregate.frames, 100);
  assert.equal(aggregate.focusBlurs, 10);
  assert.equal(aggregate.focusGains, 1);
  assert.equal(aggregate.visibilityHidden, 1);
  assert.equal(aggregate.tabSwitches, 1);
  assert.equal(aggregate.windowSwitches, 1);
  assert.equal(aggregate.debuggerLost, 1);
  assert.equal(aggregate.focusEvents.length, 8);
  assert.equal(aggregate.focusEvents.at(-1).at, 7008);
  session.round.endType = 'confirmed_game_over';
  collectFocus(session, 'window.blur', {}, 8000);
  assert.equal(session.focusSummary.focusBlurs, 10);
});

test('elapsed seconds drive a one-file export and a confirmed snapshot clears only archived rounds', async () => {
  const entries = {};
  const storage = {
    async get(key) {
      return key == null ? structuredClone(entries) : { [key]: structuredClone(entries[key]) };
    },
    async set(values) { Object.assign(entries, structuredClone(values)); },
    async remove(keys) { for (const key of keys) delete entries[key]; }
  };
  const store = records.createStore(storage);
  await store.put({
    runId: 'session:1', startedAt: 1000, endedAt: 76432,
    endType: 'confirmed_game_over', mode: 'crossing-head-recheck',
    metrics: { headMisses: 5, headRejectStages: { eye: 4 }, tail: [{ t: 76400, action: -1 }] }
  });
  await store.put({
    runId: 'stale:2', startedAt: 80000, endedAt: null,
    endType: 'in_progress'
  });
  const archived = await store.list(new Set());
  const exported = records.csv(archived);
  assert.match(exported, /durationSec/);
  assert.match(exported, /walking_to_confirmed_over/);
  assert.match(exported, /75\.4/);
  assert.match(exported, /headRejectStagesJson/);
  assert.match(exported, /partial_or_interrupted/);
  const snapshot = archived.map(record => ({
    runId: record.runId, startedAt: record.startedAt, endedAt: record.endedAt,
    endType: record.endType, revision: record.revision ?? null
  }));
  await store.put({
    runId: 'new:3', startedAt: 86000, endedAt: 92000,
    endType: 'confirmed_game_over'
  });
  const result = await store.clearArchived(snapshot);
  assert.equal(result.cleared, 2);
  assert.deepEqual(Array.from(await store.list(new Set()), record => record.runId), ['new:3']);
});

test('archived records survive cancellation, active sessions and post-export edits', async () => {
  const entries = {};
  const storage = {
    async get(key) {
      return key == null ? structuredClone(entries) : { [key]: structuredClone(entries[key]) };
    },
    async set(values) { Object.assign(entries, structuredClone(values)); },
    async remove(keys) { for (const key of keys) delete entries[key]; }
  };
  const store = records.createStore(storage);
  await store.put({
    runId: 'session:1', startedAt: 1000, endedAt: 2000,
    endType: 'confirmed_game_over'
  });
  const snapshot = (await store.list(new Set())).map(record => ({
    runId: record.runId, startedAt: record.startedAt, endedAt: record.endedAt,
    endType: record.endType, revision: record.revision ?? null
  }));
  await assert.rejects(store.clearArchived(snapshot, new Set(['session:1'])));
  await assert.rejects(store.clearArchived([]));
  await store.put({
    runId: 'session:1', startedAt: 1000, endedAt: 2000,
    endType: 'confirmed_game_over', metrics: { headMisses: 2 }
  });
  await assert.rejects(store.clearArchived(snapshot), /changed/);
  assert.equal((await store.list(new Set())).length, 1);
});

test('release-facing files use English and the manifest excludes score OCR', () => {
  for (const file of ['content.js', 'background.js', 'run-log.js', 'README.md']) {
    assert.doesNotMatch(readFileSync(path.join(__dirname, '..', file), 'utf8'), /[\uac00-\ud7a3]/,
      file + ' contains non-English UI copy');
  }
  const manifest = JSON.parse(readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'));
  assert.equal(manifest.version, '0.4.10');
  assert.equal(manifest.content_scripts[0].js.includes('score-reader.js'), false);
});
