'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function load(file, scope = {}) {
  vm.runInNewContext(readFileSync(path.join(__dirname, '..', file), 'utf8'), scope, { filename: file });
  return scope;
}

const vision = load('vision.js').__storkAutopilotVision;
const policy = load('control.js').__storkAutopilotCore;
const runLog = load('run-log.js').__storkAutopilotRunLog;
const runMetrics = load('run-metrics.js').__storkAutopilotRunMetrics;
const workerScripts = { importScripts() {}, __storkAutopilotRunLog: runLog,
  __storkAutopilotFocusTrace: load('focus-trace.js').__storkAutopilotFocusTrace };

test('WAFlash canvas geometry accounts for horizontal and vertical letterboxing', () => {
  let box;
  const canvas = { getBoundingClientRect: () => box };
  const stageVision = load('vision.js', {
    document: { querySelector: () => canvas },
    getComputedStyle: () => ({ visibility: 'visible' })
  }).__storkAutopilotVision;
  box = { left: 25, top: -12, width: 960, height: 530 };
  const wide = stageVision.discoverStage();
  assert.equal(wide.rect.width, 848);
  assert.equal(wide.rect.left, 81);
  assert.equal(wide.rect.top, -12);
  box = { left: 20, top: 10, width: 550, height: 630 };
  const tall = stageVision.discoverStage();
  assert.equal(tall.rect.height, 400);
  assert.equal(tall.rect.top, 125);
  assert.equal(tall.rect.left, -25);
});

function image() {
  const { width, height } = vision;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  function draw(left, top, right, bottom, ink = () => true) {
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        if (!ink(x, y)) continue;
        const i = 4 * (y * width + x);
        data.fill(0, i, i + 3);
      }
    }
  }
  return { data, draw };
}

test('scene classification distinguishes the two Space prompts, distance and retry menu', () => {
  let frame = image();
  assert.equal(vision.scene(frame), 'unknown');
  frame.draw(56, 29, 175, 42);
  frame.draw(55, 49, 405, 54);
  frame.draw(58, 94, 254, 104);
  assert.equal(vision.scene(frame), 'title');

  frame = image();
  frame.draw(56, 29, 307, 45);
  assert.equal(vision.scene(frame), 'ready');

  frame = image();
  frame.draw(74, 24, 105, 42);
  assert.equal(vision.scene(frame), 'walking');
  frame.draw(59, 24, 66, 42);
  assert.equal(vision.scene(frame), 'walking');

  frame = image();
  frame.draw(221, 24, 310, 76);
  frame.draw(332, 43, 391, 51, x => x % 3 !== 0);
  assert.equal(vision.scene(frame), 'unknown');
  frame.draw(347, 63, 373, 72, x => x % 2 !== 0);
  assert.equal(vision.scene(frame), 'over');
  frame.draw(332, 54, 391, 60);
  assert.equal(vision.scene(frame), 'unknown');
});

test('head tracking requires a bounded outline and an eye, and rejects a fallen head', () => {
  function bird(cx, cy, eye) {
    const frame = image();
    frame.draw(cx - 13, cy - 13, cx + 14, cy + 14, (x, y) => {
      const radius = Math.hypot(x - cx, y - cy);
      return (radius >= 9 && radius <= 11) || (eye && x === cx + 1 && y === cy - 2);
    });
    return frame;
  }

  const tracker = vision.createTracker();
  assert.equal(tracker.find(bird(261, 145, false)), null);
  const head = tracker.find(bird(261, 145, true));
  assert.equal(head.x, 261 / vision.width);
  assert.equal(head.y, 145 / vision.height);
  assert.equal(tracker.find(bird(260, 228, true)), null);
  assert.equal(tracker.find(bird(334, 148, true), head), null);
  assert.ok(tracker.find(bird(334, 148, true)));

  for (const [frame, anchor, stage] of [
    [image(), null, 'no-candidate'],
    [bird(261, 145, false), head, 'eye'],
    [bird(260, 228, false), head, 'eye'],
    [bird(260, 228, true), head, 'vertical'],
    [bird(334, 148, true), head, 'movement']
  ]) {
    const trace = {};
    assert.equal(tracker.find(frame, anchor, undefined, trace), null);
    assert.equal(trace.headRejectStage, stage);
    if (stage === 'no-candidate') assert.equal(trace.headCandidateX, undefined);
  }
  const trace = {};
  const close = bird(312, 145, true);
  const accepted = tracker.find(close, head, () => true, trace);
  assert.equal(accepted?.x, 312 / vision.width);
  assert.equal(trace.headRejectStage, undefined);
  assert.equal(tracker.find(close, head, () => false, trace), null);
  assert.equal(trace.headRejectStage, 'movement');
  assert.equal(trace.headBodyCheck, 'rejected');
  assert.match(trace.headRejectCounts, /movement:1/);
});

test('fixed preset uses the full legacy controller, not a new balance formula', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(policy.settings)),
    { gain: 8, damping: 1.1, center: 0.54, invert: false, latencyCompensationMs: 100 });
  const controller = policy.create();
  const left = controller.step({ x: 0.48, y: 0.49 }, 1000);
  assert.equal(left.action, 1);
  assert.equal(left.controllerVersion, 'v0.9.1');
  assert.ok(left.holdMs <= 82);
  const correction = controller.step({ x: 0.62, y: 0.49 }, 1100);
  assert.equal(correction.action, -1);
  assert.ok(correction.holdMs <= 82);
  assert.ok('stopping' in correction);
  assert.ok('latencyMs' in correction);
  assert.ok('cooldown' in correction);
  assert.ok('estimatedAcceleration' in correction);
});

test('WAFlash game-specific head target corrects a right-leaning but nearly stationary bird', () => {
  // On the newer round-head sprite, x≈0.61 is visibly right of the ready
  // reference and should receive an immediate left correction without needing
  // a velocity observation; the unchanged original controller formula does it.
  const bird = policy.create();
  const d = bird.step({ x: 0.61, y: 0.56 }, 1000);
  assert.equal(d.action, -1);
  assert.ok(d.holdMs > 0 && d.holdMs <= 82);
  assert.ok(d.err > 0.06);
  const upright = policy.create().step({ x: 0.54, y: 0.49 }, 1000);
  assert.equal(upright.action, 0);
});

test('WAFlash observation adapter matches fixed control equations frame by frame', () => {
  const scope = load('control.js');
  const direct = scope.__storkAutopilotFixedCore.create();
  const adapted = scope.__storkAutopilotCore.create();
  let last = null, velocity = 0, gap = false;
  const samples = [
    [0.58, 1000, null, false],
    [0.60, 1100, { id: 1, action: 1, keyDownAt: 1020, keyUpAt: 1070, actualMs: 50 }, false],
    [0.62, 1200, { id: 2, action: -1, keyDownAt: 1120, keyUpAt: 1190, actualMs: 70 }, false],
    [0.585, 1320, { id: 3, action: -1, keyDownAt: 1220, keyUpAt: 1300, actualMs: 80 }, false],
    [0.58, 1725, null, true],
    [0.56, 1840, null, false],
    [0.57, 1920, { id: 4, action: 1, keyDownAt: 1850, keyUpAt: 1900, actualMs: 50 }, false]
  ];
  for (const [x, t, input, miss] of samples) {
    if (miss) {
      adapted.missing();
      last = null;
      velocity = 0;
      gap = true;
    }
    const dt = last ? Math.max(.03, Math.min(.4, (t - last.t) / 1000)) : .1;
    if (last) {
      const dx = Math.max(-1.1, Math.min(1.1, (x - last.x) / dt));
      velocity = velocity * .68 + dx * .32;
    }
    last = { x, t };
    const expected = direct.step({
      t, x, stageLeft: 0, stageWidth: 1, velocity, settings: policy.settings,
      quality: 3, observationGap: gap, lastInput: gap ? null : input
    });
    const actual = adapted.step({ x, y: 0.49 }, t, input);
    for (const key of ['action', 'holdMs', 'speed', 'projected',
      'stopping', 'estimatedAcceleration', 'responseSamples',
      'cooldown', 'coast', 'velocityMethod', 'inputLatencyMs']) {
      assert.equal(actual[key], expected[key], 'mismatch in ' + key + ' at ' + t);
    }
    gap = false;
  }
  assert.ok(adapted.summary().responseSamples >= 3);
});

test('reacquisition clears the velocity EMA and skips input learning across the gap', () => {
  const adapter = policy.create();
  const step = (x, t, input) => adapter.step({ x, y: 0.49 }, t, input);
  step(0.54, 1000);
  assert.ok(step(0.58, 1100).speed > 0);
  adapter.missing();
  const pulse = { id: 1, action: 1, keyDownAt: 1120, keyUpAt: 1170, actualMs: 50 };
  const reacquired = step(0.50, 1300, pulse);
  assert.equal(reacquired.velocityFallback, 'missing');
  assert.equal(reacquired.speed, 0);
  assert.equal(reacquired.stopping, 0);
  assert.equal(reacquired.responseSamples, 0);
  const nextPulse = { id: 2, action: 1, keyDownAt: 1320, keyUpAt: 1370, actualMs: 50 };
  const next = step(0.51, 1400, nextPulse);
  assert.equal(next.velocityMethod, 'adjacent-position');
  assert.equal(next.responseSamples, 1);
});

test('policy diagnostics expose requested direction when coasting and cooldown suppress it', () => {
  const fixed = load('control.js').__storkAutopilotFixedCore;
  const step = (core, x, t, velocity = 0) => core.step({
    x, t, stageLeft: 0, stageWidth: 1, velocity, quality: 0, settings: policy.settings
  });
  const coast = step(fixed.create(), 0.64, 1000, -0.32);
  assert.equal(coast.requestedAction, 1);
  assert.equal(coast.action, 0);
  assert.equal(coast.coast, true);
  assert.equal(coast.cooldown, false);
  const core = fixed.create();
  assert.equal(step(core, 0.62, 1000).action, -1);
  const cooldown = step(core, 0.46, 1100);
  assert.equal(cooldown.requestedAction, 1);
  assert.equal(cooldown.action, 0);
  assert.equal(cooldown.cooldown, true);
  assert.equal(cooldown.urgent, false);
  const urgent = step(core, 0.25, 1200);
  assert.equal(urgent.action, 1);
  assert.equal(urgent.urgent, true);
  assert.equal(urgent.cooldown, false);
});

function contentHarness(options = {}) {
  let now = 1000;
  let screen;
  let hasHead = true;
  let headX = options.headX ?? 0.57;
  let bodyAvailable = !!options.bodyAvailable;
  let bodyX = 0.49;
  let poseReference = 0.6;
  let poseX = 0.48;
  let player = null;
  let windowFocused = true;
  let canvasFocusable = true;
  let runtimeListener;
  let runId;
  let exportBlob;
  let archived = Array.isArray(options.records) ? structuredClone(options.records) : null;
  const controls = new Map();
  const documentEvents = new Map();
  const windowEvents = new Map();
  const requests = [];
  const rect = { left: 30, top: 10, width: 480, height: 300 };
  const stage = { element: { isConnected: true }, rect, canvasRect: rect };
  const otherElement = {};
  const document = {
    hidden: false,
    get visibilityState() { return this.hidden ? 'hidden' : 'visible'; },
    body: {},
    hasFocus: () => windowFocused,
    addEventListener(type, fn) { documentEvents.set(type, fn); },
    documentElement: { appendChild() {} },
    createElement(tag) {
      if (tag === 'div') {
        return {
          style: {},
          attachShadow() { return this.shadowRoot; },
          shadowRoot: {
            getElementById(id) {
              if (!controls.has(id)) {
                const mode = options.panelDefault
                  ? /<option value="([^"]+)" selected>/.exec(this.innerHTML)?.[1]
                  : options.mode || 'head';
                controls.set(id, { value: id === 'controlMode' ? mode : undefined,
                  addEventListener(event, fn) { this[event] = fn; },
                  replaceChildren(...items) { this.options = items; this.value = items[0]?.value ?? ''; },
                  removeAttribute(key) { delete this[key]; } });
              }
              return controls.get(id);
            }
          }
        };
      }
      if (tag === 'a') return { click() {}, remove() {} };
      return {
        getContext() {
          return { fillRect() {}, drawImage() {}, putImageData() {}, getImageData: () => ({ screen, hasHead }) };
        },
        toDataURL: () => 'data:image/png;base64,AA=='
      };
    }
  };
  stage.element.scrollIntoView = () => {};
  stage.element.focus = () => {
    if (!canvasFocusable || document.activeElement === stage.element) return;
    document.activeElement = stage.element;
    documentEvents.get('focusin')({ target: stage.element });
  };
  const mockVision = {
    width: vision.width,
    height: vision.height,
    discoverStage: () => stage,
    playerButton: () => player,
    pointOn: () => true,
    retryPoint: vision.retryPoint,
    scene: pixels => pixels.screen,
    createTracker: () => ({ find: (pixels, previous, recheck, trace) => {
      if (!pixels.hasHead && trace && options.headRejectStage) {
        trace.headRejectStage = options.headRejectStage;
      }
      return pixels.hasHead ? { x: headX, y: 0.49 } : null;
    } })
  };
  load('content.js', {
    document, innerWidth: 640, innerHeight: 450, window: {
      scrollX: 12, scrollY: 30, confirm: () => options.confirmArchive === true,
      addEventListener(type, fn) { windowEvents.set(type, fn); }
    },
    location: { origin: 'https://waflash.org', pathname: '/2825' },
    crypto: { randomUUID: () => 'test-session' },
    Date: class FixedClockDate extends Date { static now() { return now; } },
    atob, Blob, performance: { timeOrigin: 0, now: () => now },
    setTimeout() {},
    URL: {
      createObjectURL(blob) { exportBlob = blob; return 'blob:test'; },
      revokeObjectURL() {}
    },
    createImageBitmap: async () => ({ width: 640, height: 450, close() {} }),
    __storkAutopilotVision: mockVision, __storkAutopilotCore: policy,
    __storkAutopilotDiagnostics: load('diagnostics.js').__storkAutopilotDiagnostics,
    __storkAutopilotRunLog: runLog,
    __storkAutopilotRunMetrics: runMetrics,
    __storkAutopilotFrameEvidence: options.frameEvidence,
    __storkAutopilotPose: {
      createPoseTracker: () => ({
        observe: () => bodyAvailable
          ? { signal: { x: poseX, y: 0.49 }, body: { x: bodyX, y: 0.65 },
              angle: 0.4, reference: poseReference } : null,
        missing() {}, reset() {}
      })
    },
    chrome: { runtime: {
      sendMessage: async request => {
        requests.push(request);
        if (request.type === 'STORK_RUNS_LIST') return archived
          ? { ok: true, records: structuredClone(archived) }
          : { ok: false, message: 'Test fixture has no records' };
        if (request.type === 'STORK_RUNS_CLEAR') {
          if (!archived) return { ok: false, message: 'No history' };
          const ids = new Set(request.snapshot.map(record => record.runId));
          archived = archived.filter(record => !ids.has(record.runId));
          return { ok: true, cleared: ids.size };
        }
        runId = request.id;
        return { ok: true };
      },
      onMessage: { addListener(fn) { runtimeListener = fn; } }
    } }
  });

  function message(type, details) {
    return new Promise(resolve => runtimeListener({ id: runId, type, ...details }, {}, resolve));
  }

  return {
    requests,
    press: mode => controls.get(mode).click(),
    saveBatch: async () => {
      await controls.get('exportRuns').click();
      return exportBlob?.text();
    },
    batchRecords: () => archived,
    saveLabel: () => controls.get('exportRuns').textContent,
    saveStatus: () => controls.get('logStatus').textContent,
    armEvidence() {
      controls.get('armEvidence').checked = true;
      controls.get('armEvidence').change();
    },
    isEvidenceArmed: () => controls.get('armEvidence').checked,
    armHeadDiagnostics() {
      controls.get('armHeadDiagnostics').checked = true;
      controls.get('armHeadDiagnostics').change();
    },
    armFocusTrace() {
      controls.get('armFocusTrace').checked = true;
      controls.get('armFocusTrace').change();
    },
    fireFocus(focused) {
      windowFocused = focused;
      windowEvents.get(focused ? 'focus' : 'blur')();
    },
    hideTab() {
      document.hidden = true;
      documentEvents.get('visibilitychange')();
    },
    continuousDisabled: () => controls.get('continuous').disabled,
    setRecording({ save = true, saveImages = false, maxRounds = 10 } = {}) {
      controls.get('autoSave').checked = save;
      controls.get('saveImages').checked = saveImages;
      controls.get('maxRounds').value = String(maxRounds);
    },
    displayedMode: () => controls.get('modeStatus').textContent,
    count: () => controls.get('count').textContent,
    setPlayer: point => { player = point; },
    setHeadX: x => { headX = x; },
    setBodyAvailable: enabled => { bodyAvailable = enabled; },
    setBodyX: x => { bodyX = x; },
    setPoseReference: reference => { poseReference = reference; },
    setPoseX: x => { poseX = x; },
    scroll: () => documentEvents.get('scroll')(),
    blur: () => { document.activeElement = document.body; },
    focusOutside: () => { document.activeElement = otherElement; },
    setWindowFocused: focused => { windowFocused = focused; },
    setCanvasFocusable: focusable => { canvasFocusable = focusable; },
    canvasFocused: () => document.activeElement === stage.element,
    outsidePointer: () => documentEvents.get('pointerdown')({ target: document.body, isTrusted: true }),
    layout: () => message('STORK_LAYOUT'),
    authorize: command => message('STORK_AUTHORIZE', { command }),
    time: () => now,
    key(type, code, time, isTrusted = true) {
      documentEvents.get(type)({ code, isTrusted, target: stage.element, timeStamp: time });
    },
    finish(reason, input) {
      runtimeListener({ id: runId, type: 'STORK_STOPPED', reason, input }, {}, () => {});
    },
    async export() {
      controls.get('exportTrace').click();
      return exportBlob?.text();
    },
    async see(next, advance = 100, track = true, input, captureSource, observationOffset, sceneCheck) {
      screen = next;
      hasHead = track;
      now += advance;
      const { geometry } = await message('STORK_LAYOUT');
      return message('STORK_FRAME', { geometry, capturedAt: now - 12, captureDoneAt: now - 3,
        frame: 'AA==', input, captureSource, sceneCheck,
        observedAt: observationOffset == null ? undefined : now - 12 + observationOffset });
    }
  };
}

test('a fresh panel uses the head-recheck policy and no armed diagnostics', async () => {
  const game = contentHarness({ panelDefault: true, bodyAvailable: true });
  assert.ok(!game.continuousDisabled());
  game.press('continuous');
  const first = await game.see('walking');
  assert.equal(first.roundEvent.mode, 'crossing-head-recheck');
  assert.equal(game.displayedMode(), 'Control policy: Stream Wait + Head Recheck');
  assert.equal(game.requests[0].focusDiagnostics, undefined);
  const { stream } = await game.layout();
  assert.equal(stream.alignTimes, true);
  assert.equal(stream.extendedWait, true);
});

test('an invalid mode value falls back to the release policy', async () => {
  const game = contentHarness({ mode: 'invalid' });
  game.press('single');
  assert.equal((await game.see('walking')).roundEvent.mode, 'crossing-head-recheck');
});

test('page focus events are opt-in and precede the existing hidden-tab stop request', () => {
  const baseline = contentHarness();
  baseline.press('single');
  baseline.fireFocus(false);
  baseline.hideTab();
  assert.deepEqual(Array.from(baseline.requests, r => r.type),
    ['STORK_START', 'STORK_FOCUS_EVENT', 'STORK_FOCUS_EVENT', 'STORK_STOP']);
  assert.equal(baseline.requests[1].event.type, 'window.blur');
  assert.equal(baseline.requests[2].event.type, 'document.visibilitychange');
  assert.equal(baseline.requests[0].focusDiagnostics, undefined);
  const game = contentHarness();
  game.armFocusTrace();
  assert.ok(game.continuousDisabled());
  game.press('single');
  game.fireFocus(false);
  game.fireFocus(true);
  game.hideTab();
  assert.deepEqual(Array.from(game.requests.slice(1, -1), r => r.event.type),
    ['window.blur', 'window.focus', 'document.visibilitychange']);
  assert.equal(game.requests[0].focusDiagnostics.visibility, 'visible');
  assert.equal(game.requests[1].event.hasFocus, false);
  assert.equal(game.requests.at(-2).event.visibility, 'hidden');
  assert.equal(game.requests.at(-1).focusSource, 'document.visibilitychange');
  assert.equal(game.requests.at(-1).reason, baseline.requests.at(-1).reason);
});

test('frame evidence is opt-in for one single run and leaves decisions and diagnostic CSV unchanged', async () => {
  const recorded = [];
  let buffers = 0;
  const frameEvidence = { createBuffer() {
    buffers++;
    return { add: row => recorded.push(row), select: () => ({ entries: [] }) };
  } };
  async function play(game) {
    game.press('single');
    const warmup = await game.see('walking');
    const correction = await game.see('walking');
    await game.see('over');
    const over = await game.see('over');
    game.finish('Single round complete');
    return { warmup, correction, over, csv: await game.export() };
  }
  const base = await play(contentHarness({ mode: 'crossing-stream-wait' }));
  assert.equal(buffers, 0);
  const game = contentHarness({ mode: 'crossing-stream-wait', frameEvidence });
  game.armEvidence();
  assert.equal(game.continuousDisabled(), true);
  game.press('continuous');
  assert.equal(buffers, 0);
  const armed = await play(game);
  assert.deepEqual(JSON.parse(JSON.stringify(armed)), JSON.parse(JSON.stringify(base)));
  assert.strictEqual(game.isEvidenceArmed(), false);
  assert.equal(recorded.length, 4);
  assert.equal(recorded.at(-1).event, 'game-over');
  assert.equal(recorded.at(-1).runId, 'test-session:1');
  await play(game);
  assert.equal(buffers, 1);
  assert.equal(recorded.length, 4);
});

test('head rejection CSV columns are opt-in and do not change the control replies', async () => {
  async function play(game) {
    game.press('single');
    await game.see('walking');
    const replies = [await game.see('walking'), await game.see('walking', 80, false), await game.see('walking')];
    game.finish('User stopped');
    return { replies, csv: await game.export() };
  }
  const game = contentHarness({ mode: 'crossing-stream-wait' });
  const baseline = await play(game);
  game.armHeadDiagnostics();
  assert.ok(game.continuousDisabled());
  const withDiagnostics = await play(game);
  assert.deepEqual(withDiagnostics.replies, baseline.replies);
  assert.doesNotMatch(baseline.csv, /headScanMs/);
  assert.match(withDiagnostics.csv, /headScanMs,headRejectStage/);
  assert.match(withDiagnostics.csv, /unknown,,0\.57,0\.49,true/);
  assert.doesNotMatch((await play(game)).csv, /headScanMs/);
});

test('distance strategy brakes threatening reversals with bounded pulses on either side', () => {
  for (const direction of [-1, 1]) {
    const baseline = policy.create();
    const distance = policy.create({ earlyBrake: true });
    const before = { x: 0.54 + direction * 0.060, y: 0.49 };
    const after = { x: 0.54 + direction * 0.028, y: 0.49 };
    assert.equal(baseline.step(before, 1000).action, -direction);
    assert.equal(distance.step(before, 1000).action, -direction);
    const blocked = baseline.step(after, 1100);
    const braked = distance.step(after, 1100);
    assert.equal(blocked.cooldown, true);
    assert.equal(blocked.action, 0);
    assert.equal(braked.action, direction);
    assert.equal(braked.reversalBrake, true);
    assert.equal(braked.cooldown, false);
    assert.equal(braked.projected, blocked.projected);
    assert.ok(braked.holdMs >= 20 && braked.holdMs <= 32);
  }
});

test('distance strategy keeps normal decisions across a gap, slow observations and shallow reversals', () => {
  for (const [start, end, elapsed, gap] of [
    [0.600, 0.568, 100, true],
    [0.640, 0.582, 190, false],
    [0.600, 0.576, 100, false]
  ]) {
    const decisions = [policy.create(), policy.create({ earlyBrake: true })].map(controller => {
      controller.step({ x: start }, 1000);
      if (gap) controller.missing();
      return controller.step({ x: end }, 1000 + elapsed);
    });
    assert.equal(decisions[1].reversalBrake, false);
    assert.equal(decisions[1].action, decisions[0].action);
    assert.equal(decisions[1].holdMs, decisions[0].holdMs);
  }
});

test('distance mode switches to ordinary head control during torso loss and resumes its own policy', async () => {
  const game = contentHarness({ mode: 'distance', headX: 0.54, bodyAvailable: true });
  game.setPoseX(0.60);
  game.press('continuous');
  await game.see('walking');
  assert.equal((await game.see('walking')).action, -1);
  game.setPoseX(0.568);
  assert.equal((await game.see('walking')).reversalBrake, true);
  game.setBodyAvailable(false);
  for (let i = 0; i < 3; i++) {
    const fallback = await game.see('walking');
    assert.equal(fallback.action, 0);
    assert.equal(fallback.reversalBrake, false);
  }
  game.setBodyAvailable(true);
  game.setPoseX(0.60);
  assert.equal((await game.see('walking')).action, -1);
  game.setPoseX(0.568);
  assert.equal((await game.see('walking')).reversalBrake, true);
  game.finish('User stopped');
  const { analyzeCsv } = require('../scripts/analyze-balance.js');
  const [run] = analyzeCsv(await game.export());
  assert.equal(run.mode, 'distance');
  assert.equal(run.reversalBrakes, 2);
  assert.equal(run.tail.reversalBrakes, 2);
});

test('center damping shortens momentum brakes while preserving the chosen direction', () => {
  const holds = [];
  for (const side of [-1, 1]) {
    const [ordinary, damped] = [policy.create({ earlyBrake: true }), policy.create({ centerDamping: true })]
      .map(controller => {
        controller.step({ x: 0.54 - side * 0.020 }, 1000);
        return controller.step({ x: 0.54 + side * 0.007 }, 1100);
      });
    assert.equal(damped.action, -side);
    assert.equal(damped.action, ordinary.action);
    assert.equal(damped.projected, ordinary.projected);
    assert.equal(damped.unshapedHoldMs, ordinary.holdMs);
    assert.ok(damped.holdMs >= 20 && damped.holdMs <= 35);
    assert.ok(damped.holdMs < ordinary.holdMs);
    holds.push(damped.holdMs);
  }
  assert.ok(holds[0] < holds[1]);
});

test('center damping preserves large-lean corrections and ignores unreliable motion', () => {
  for (const [start, end, interval, missing] of [
    [0.560, 0.600, 100, false],
    [0.508, 0.551, 100, true],
    [0.500, 0.570, 200, false]
  ]) {
    const decisions = [policy.create({ earlyBrake: true }), policy.create({ centerDamping: true })]
      .map(controller => {
        controller.step({ x: start }, 1000);
        if (missing) controller.missing();
        return controller.step({ x: end }, 1000 + interval);
      });
    assert.equal(decisions[1].action, decisions[0].action);
    assert.equal(decisions[1].holdMs, decisions[0].holdMs);
    assert.equal(decisions[1].unshapedHoldMs, undefined);
  }
});

test('center damping exports changed pulse lengths and restores ordinary head fallback during pose loss', async () => {
  const game = contentHarness({ mode: 'damped', headX: 0.54, bodyAvailable: true });
  game.setPoseX(0.508);
  game.press('continuous');
  await game.see('walking');
  await game.see('walking');
  game.setPoseX(0.551);
  const brake = await game.see('walking');
  assert.equal(brake.action, -1);
  assert.equal(brake.unshapedHoldMs, 47);
  assert.equal(brake.holdMs, 35);
  game.setBodyAvailable(false);
  const fallback = await game.see('walking');
  assert.equal(fallback.action, 0);
  assert.equal(fallback.unshapedHoldMs, undefined);
  game.finish('User stopped');
  const { analyzeCsv } = require('../scripts/analyze-balance.js');
  const [run] = analyzeCsv(await game.export());
  assert.equal(run.mode, 'damped');
  assert.equal(run.dampedPulses, 1);
  assert.equal(run.tail.dampedPulses, 1);
});

test('fast feedback requests a stream only during the walk and uses the damped controller', async () => {
  const game = contentHarness({ mode: 'fast', bodyAvailable: true });
  game.press('continuous');
  assert.equal((await game.layout()).stream, undefined);
  game.setPoseX(0.508);
  await game.see('walking', 100, true, undefined, 'screenshot');
  const { stream } = await game.layout();
  assert.equal(stream.scrollX, 12);
  assert.equal(stream.scrollY, 30);
  await game.see('walking', 100, true, undefined, 'stream');
  game.setPoseX(0.551);
  const brake = await game.see('walking', 100, true, undefined, 'stream');
  assert.equal(brake.unshapedHoldMs, 47);
  assert.equal(brake.holdMs, 35);
  await game.see('over');
  assert.equal((await game.layout()).stream.sceneCheck, 'game-over');
  assert.equal((await game.see('over')).command, 'retry');
  assert.equal((await game.layout()).stream, undefined);
  game.finish('User stopped');
  const { analyzeCsv } = require('../scripts/analyze-balance.js');
  const [run] = analyzeCsv(await game.export());
  assert.equal(run.captureSources.stream.n, 2);
  assert.equal(run.captureSources.stream.median, 9);
  assert.equal(run.decisionIntervalMs.median, 100);
});

test('capture alignment sends the midpoint to the controller while retaining the original observation key', async () => {
  const game = contentHarness({ mode: 'synced', bodyAvailable: true });
  game.setPoseX(0.54);
  game.press('continuous');
  await game.see('walking');
  assert.equal((await game.layout()).stream.alignTimes, true);
  await game.see('walking', 100, true, undefined, 'screenshot', 34);
  const fallbackRequestAt = game.time() - 12;
  game.setPoseX(0.563);
  const next = await game.see('walking', 100, true, undefined, 'stream');
  assert.equal(next.velocityDtMs, 66);
  game.finish('User stopped');
  const csv = await game.export();
  const [header, ...rows] = csv.trim().split(/\r?\n/);
  const columns = header.split(',');
  const fallback = rows.map(row => row.split(',')).find(row => row[columns.indexOf('captureSource')] === 'screenshot');
  assert.equal(Number(fallback[columns.indexOf('t')]), fallbackRequestAt);
  assert.equal(Number(fallback[columns.indexOf('observedAt')]), fallbackRequestAt + 34);
});

test('verified single-frame recovery applies a bounded correction and seeds adjacent velocity', async () => {
  const game = contentHarness({ mode: 'recover', headX: 0.54, bodyAvailable: true });
  game.setPoseX(0.54);
  game.press('continuous');
  assert.equal((await game.see('walking')).action, undefined);
  assert.equal((await game.layout()).stream.alignTimes, true);
  assert.equal((await game.see('walking', 80)).action, 0);
  assert.equal((await game.see('walking', 80, false)).action, undefined);

  game.setHeadX(0.58);
  game.setPoseX(0.665);
  const recovered = await game.see('walking', 80);
  assert.equal(recovered.verifiedRecovery, true);
  assert.equal(recovered.action, -1);
  assert.equal(recovered.holdMs, 32);
  assert.equal(recovered.speed, 0);
  assert.equal(recovered.velocityFallback, 'missing');

  game.setPoseX(0.685);
  const next = await game.see('walking', 80);
  assert.equal(next.verifiedRecovery, undefined);
  assert.equal(next.velocityMethod, 'adjacent-position');
  assert.equal(next.velocityDtMs, 80);
  assert.ok(next.speed > 0);

  game.finish('User stopped');
  const { analyzeCsv } = require('../scripts/analyze-balance.js');
  const [round] = analyzeCsv(await game.export());
  assert.equal(round.verifiedRecoveries, 1);
  assert.equal(round.recoveryPulses, 1);
});

test('early recovery requires a recent, continuous walking pose in recovery mode', async () => {
  const cases = [
    { name: 'two losses', afterLoss: game => game.see('walking', 60, false) },
    { name: 'expired anchor', advance: 161 },
    { name: 'missing torso', afterLoss: game => game.setBodyAvailable(false) },
    { name: 'distant head', afterLoss: game => game.setHeadX(0.62) },
    { name: 'distant torso', afterLoss: game => game.setBodyX(0.57) },
    { name: 'changed torso reference', afterLoss: game => game.setPoseReference(0.7) },
    { name: 'ambiguous screen', afterLoss: game => game.see('unknown', 40) },
    { name: 'changed viewport', afterLoss: game => game.scroll() },
    { name: 'comparison mode', mode: 'synced' }
  ];
  for (const { name, mode = 'recover', advance = 80, afterLoss } of cases) {
    const game = contentHarness({ mode, headX: 0.54, bodyAvailable: true });
    game.setPoseX(0.54);
    game.press('continuous');
    await game.see('walking');
    await game.see('walking', 80);
    await game.see('walking', 60, false);
    await afterLoss?.(game);
    game.setPoseX(0.665);
    const next = await game.see('walking', advance);
    assert.equal(next.verifiedRecovery, undefined, name);
    assert.equal(next.action, undefined, name);
  }
});

test('pulse timing mode uses deadlines only for short directional corrections', async () => {
  const game = contentHarness({ mode: 'timed', headX: 0.54, bodyAvailable: true });
  game.setPoseX(0.54);
  game.press('continuous');
  await game.see('walking');
  assert.equal((await game.layout()).stream.alignTimes, true);
  assert.equal((await game.see('walking', 80)).timedPulse, undefined);
  await game.see('walking', 80, false);
  game.setPoseX(0.665);
  const recovered = await game.see('walking', 80);
  assert.equal(recovered.verifiedRecovery, true);
  assert.equal(recovered.holdMs, 32);
  assert.equal(recovered.timedPulse, true);
  game.setPoseX(0.84);
  const large = await game.see('walking', 80);
  assert.ok(large.holdMs > 35);
  assert.equal(large.timedPulse, undefined);
});

test('long pulse experiment changes the release schedule only', async () => {
  const decisions = [];
  for (const mode of ['crossing', 'crossing-deadline', 'crossing-stream-wait']) {
    const game = contentHarness({ mode, headX: 0.54, bodyAvailable: true });
    game.setPoseX(0.54);
    game.press('single');
    await game.see('walking');
    assert.equal((await game.layout()).stream.extendedWait, mode === 'crossing-stream-wait');
    await game.see('walking', 80);
    game.setPoseX(0.84);
    decisions.push(await game.see('walking', 80));
  }
  const [baseline, candidate, streamWait] = decisions;
  assert.ok(baseline.holdMs > 35);
  assert.ok(baseline.action !== 0);
  assert.equal(baseline.timedPulse, undefined);
  assert.deepEqual({ ...baseline, timedPulse: true }, { ...candidate });
  assert.deepEqual({ ...streamWait }, { ...candidate });
});

async function beginCrossing(mode, direction) {
  const game = contentHarness({ mode, headX: 0.54 - 0.026 * direction, bodyAvailable: true });
  game.setPoseX(0.54 - 0.054 * direction);
  game.press('continuous');
  await game.see('walking');
  const initial = await game.see('walking', 80);
  assert.equal(initial.action, direction);
  return game;
}

test('a verified pose crossing permits one short timed brake against the jump in either direction', async () => {
  for (const direction of [-1, 1]) {
    const game = await beginCrossing('crossing', direction);
    game.setHeadX(0.54 + 0.054 * direction);
    game.setBodyX(0.49 + 0.015 * direction);
    game.setPoseX(0.54 + 0.030 * direction);
    const brake = await game.see('walking', 90);
    assert.equal(brake.velocityFallback, 'jump');
    assert.equal(brake.action, -direction);
    assert.equal(brake.crossingBrake, true);
    assert.equal(brake.holdMs, 24);
    assert.equal(brake.timedPulse, true);
    assert.equal(brake.unshapedHoldMs, undefined);

    const next = await game.see('walking', 90);
    assert.equal(next.crossingBrake, undefined);
    game.finish('User stopped');
    const { analyzeCsv } = require('../scripts/analyze-balance.js');
    const [round] = analyzeCsv(await game.export());
    assert.equal(round.crossingBrakes, 1);
  }
});

test('unverified crossings and the comparison mode keep the ordinary cooldown', async () => {
  const cases = [
    { name: 'unmoved head', headX: 0.532 },
    { name: 'opposite head direction', headX: 0.44 },
    { name: 'moving torso', bodyX: 0.52 },
    { name: 'changed reference', reference: 0.7 },
    { name: 'older observation', advance: 121 },
    { name: 'viewport change', before: game => game.scroll() },
    { name: 'comparison mode', mode: 'timed' }
  ];
  for (const { name, mode = 'crossing', headX = 0.594, bodyX = 0.505,
    reference = 0.6, advance = 90, before } of cases) {
    const game = await beginCrossing(mode, 1);
    before?.(game);
    game.setHeadX(headX);
    game.setBodyX(bodyX);
    game.setPoseReference(reference);
    game.setPoseX(0.570);
    const jump = await game.see('walking', advance);
    assert.equal(jump.velocityFallback, 'jump', name);
    assert.equal(jump.crossingBrake, undefined, name);
    assert.equal(jump.action, 0, name);
    assert.equal(jump.cooldown, true, name);
  }

  const gap = await beginCrossing('crossing', 1);
  await gap.see('walking', 70, false);
  gap.setHeadX(0.594);
  gap.setBodyX(0.505);
  gap.setPoseX(0.570);
  const reacquired = await gap.see('walking', 70);
  assert.equal(reacquired.crossingBrake, undefined);
  assert.equal(reacquired.action, undefined);
});

async function startFocusTest(mode = 'crossing', entry = 'continuous') {
  const game = contentHarness({ mode, headX: 0.62, bodyAvailable: true });
  game.setPoseX(0.62);
  game.press(entry);
  await game.see('walking');
  assert.equal((await game.see('walking', 80)).action, -1);
  return game;
}

test('foreground document blur recovers once per round and waits for fresh observations', async () => {
  const game = await startFocusTest();
  game.blur();
  const restored = await game.see('walking', 80);
  assert.equal(restored.focusState, 'restored');
  assert.equal(restored.action, undefined);
  assert.equal(game.canvasFocused(), true);
  assert.equal((await game.layout()).stream.changedAt, game.time());
  assert.equal((await game.see('walking', 0, true, undefined, 'stream')).action, undefined);
  assert.equal((await game.see('walking', 80, true, undefined, 'screenshot')).action, undefined);
  const resumed = await game.see('walking', 80, true, undefined, 'stream');
  assert.equal(resumed.action, -1);
  assert.equal(resumed.velocityFallback, 'missing');

  game.blur();
  const repeated = await game.see('walking', 80);
  assert.equal(repeated.stop, true);
  assert.equal(repeated.action, undefined);
  assert.equal(game.canvasFocused(), false);
  game.finish(repeated.reason);
  const { analyzeCsv } = require('../scripts/analyze-balance.js');
  const [round] = analyzeCsv(await game.export());
  assert.equal(round.focusRecoveries, 1);
});

test('focus recovery preserves other controls and intentional focus changes', async () => {
  const cases = [
    { name: 'other control', change: game => game.focusOutside() },
    { name: 'inactive window', change: game => game.setWindowFocused(false) },
    { name: 'outside pointer', change: game => game.outsidePointer() },
    { name: 'tab navigation', change: game => game.key('keydown', 'Tab', game.time()) },
    { name: 'failed focus', change: game => game.setCanvasFocusable(false) },
    { name: 'head mode', mode: 'head' },
    { name: 'single round', entry: 'single' }
  ];
  for (const { name, mode, entry, change } of cases) {
    const game = await startFocusTest(mode, entry);
    game.blur();
    change?.(game);
    const stopped = await game.see('walking', 80);
    assert.equal(stopped.stop, true, name);
    assert.equal(stopped.action, undefined, name);
    assert.equal(game.canvasFocused(), false, name);
  }
});

test('a stream-unknown end screen triggers screenshot confirmation and continuous restart', async () => {
  const game = contentHarness({ mode: 'recover', bodyAvailable: true });
  game.press('continuous');
  await game.see('walking');
  await game.see('walking');
  const unknown = await game.see('unknown', 80, false, undefined, 'stream');
  assert.equal(unknown.action, undefined);
  assert.equal(unknown.command, undefined);
  assert.equal((await game.layout()).stream.sceneCheck, 'unknown');

  const first = await game.see('over', 100, false, undefined, 'screenshot', 20, 'unknown');
  assert.equal(first.command, undefined);
  assert.equal(await game.authorize('retry'), null);
  assert.equal((await game.layout()).stream.sceneCheck, 'game-over');
  const confirmed = await game.see('over', 100, false, undefined, 'screenshot', 20, 'game-over');
  assert.equal(confirmed.command, 'retry');
  assert.ok(await game.authorize('retry'));
  assert.equal(game.count(), 'Completed rounds: 1');
  assert.equal((await game.layout()).stream, undefined);

  await game.see('ready');
  assert.equal((await game.see('ready', 800)).command, 'space');
  assert.ok(await game.authorize('space'));
  await game.see('walking');
  assert.equal((await game.layout()).stream.sceneCheck, undefined);
  game.finish('User stopped');
  const { analyzeCsv } = require('../scripts/analyze-balance.js');
  const [round] = analyzeCsv(await game.export());
  assert.equal(round.sceneChecks.unknown, 1);
  assert.equal(round.sceneChecks['game-over'], 1);
});

test('extended head loss checks screenshots until a verified head is back', async () => {
  const game = contentHarness({ mode: 'recover', bodyAvailable: true });
  game.press('continuous');
  await game.see('walking');
  await game.see('walking');
  assert.equal((await game.see('walking', 120, false)).action, undefined);
  assert.equal((await game.layout()).stream.sceneCheck, undefined);
  await game.see('walking', 140, false);
  assert.equal((await game.layout()).stream.sceneCheck, 'head-lost');
  assert.equal((await game.see('walking', 100, false, undefined, 'screenshot')).action, undefined);
  assert.equal((await game.layout()).stream.sceneCheck, 'head-lost');
  const tracked = await game.see('walking', 100, true, undefined, 'screenshot');
  assert.equal(tracked.action, undefined);
  assert.equal((await game.layout()).stream.sceneCheck, undefined);
  assert.equal((await game.see('walking', 80, true, undefined, 'stream')).controllerVersion, 'v0.9.1');
});

test('unresolved screenshot checks still stop without input', async () => {
  const game = contentHarness({ mode: 'recover', bodyAvailable: true });
  game.press('continuous');
  await game.see('walking');
  await game.see('unknown', 80, false);
  assert.equal((await game.layout()).stream.sceneCheck, 'unknown');
  assert.equal((await game.see('unknown', 3000, false, undefined, 'screenshot')).stop, undefined);
  const stopped = await game.see('unknown', 1200, false, undefined, 'screenshot');
  assert.equal(stopped.stop, true);
  assert.equal(stopped.command, undefined);
  assert.equal(stopped.action, undefined);
});

test('one start sends Space once per confirmed prompt and retries confirmed game over', async () => {
  const game = contentHarness();
  game.press('continuous');
  assert.equal((await game.see('unknown')).command, undefined);
  assert.equal((await game.see('title')).command, undefined);
  assert.equal((await game.see('title')).command, 'space');
  assert.equal((await game.authorize('space')).focused, true);
  assert.equal(await game.authorize('space'), null);
  assert.equal((await game.see('title', 500)).command, undefined);
  assert.equal((await game.see('ready')).command, undefined);
  assert.equal((await game.see('ready', 400)).command, undefined);
  assert.equal((await game.see('ready', 400)).command, 'space');
  assert.ok(await game.authorize('space'));
  assert.equal((await game.see('walking')).action, undefined);
  assert.equal((await game.see('walking')).controllerVersion, 'v0.9.1');
  assert.equal((await game.see('walking', 100, false)).action, undefined);
  assert.equal((await game.see('over')).command, undefined);
  assert.equal((await game.see('over')).command, 'retry');

  const retry = await game.authorize('retry');
  assert.equal(retry.x, 30 + 480 * vision.retryPoint.x);
  assert.equal(retry.y, 10 + 300 * vision.retryPoint.y);
  assert.equal((await game.see('over', 900)).command, undefined);
  assert.equal((await game.see('ready')).command, undefined);
  assert.equal((await game.see('ready', 800)).command, 'space');
  assert.equal(game.count(), 'Completed rounds: 1');
});

test('single mode stops after one walk, including when it starts on the retry screen', async () => {
  const game = contentHarness();
  game.press('single');
  await game.see('over');
  assert.equal((await game.see('over')).command, 'retry');
  assert.ok(await game.authorize('retry'));
  await game.see('ready');
  assert.equal((await game.see('ready', 800)).command, 'space');
  assert.ok(await game.authorize('space'));
  await game.see('walking');
  await game.see('over');
  const end = await game.see('over');
  assert.equal(end.stop, true);
  assert.equal(end.command, undefined);
  assert.equal(game.count(), 'Completed rounds: 1');
});

test('player launch uses only its confirmed button and times out without repeat clicks', async () => {
  const game = contentHarness();
  game.setPlayer({ x: 270, y: 160 });
  game.press('continuous');
  assert.equal((await game.see('unknown')).command, undefined);
  assert.equal((await game.see('unknown')).command, 'player');
  assert.deepEqual(await game.authorize('player'), { x: 270, y: 160 });
  game.setPlayer(null);
  assert.equal((await game.see('unknown', 12000)).command, undefined);
  assert.equal((await game.see('unknown', 12000)).stop, true);
});

test('CSV links input to the preceding decision, includes loss and game-over rows, and records the final release', async () => {
  const game = contentHarness({ headX: 0.65 });
  const makePulse = (id, now) => ({
    id, action: -1, decisionT: now - 12, keyDownAt: now + 3, keyDownAckAt: now + 6,
    keyUpSentAt: now + 34, keyUpAt: now + 37, actualMs: 34
  });
  game.press('continuous');
  await game.see('walking');
  assert.equal((await game.see('walking')).action, -1);
  const first = makePulse(1, game.time());
  game.key('keydown', 'ArrowLeft', first.keyDownAt + 1, false);
  game.key('keydown', 'ArrowLeft', first.keyDownAt + 2);
  game.key('keyup', 'ArrowLeft', first.keyUpSentAt + 1);
  await game.see('walking', 100, false, first);
  await game.see('walking');
  await game.see('over');
  assert.equal((await game.see('over')).command, 'retry');
  assert.ok(await game.authorize('retry'));
  await game.see('ready');
  assert.equal((await game.see('ready', 800)).command, 'space');
  assert.ok(await game.authorize('space'));
  await game.see('walking');
  assert.equal((await game.see('walking')).action, -1);
  const last = makePulse(2, game.time());
  game.key('keydown', 'ArrowLeft', last.keyDownAt + 2);
  game.key('keyup', 'ArrowLeft', last.keyUpSentAt + 1);
  game.finish('User stopped', last);

  const { analyzeCsv } = require('../scripts/analyze-balance.js');
  const csv = await game.export();
  const [gameOver, stopped] = analyzeCsv(csv);
  assert.match(csv, /head-lost/);
  assert.match(csv, /reacquired/);
  assert.equal(gameOver.end, 'game-over');
  assert.equal(gameOver.lastDecisionToEndMs, 400);
  assert.equal(gameOver.overConfirmationMs, 100);
  assert.equal(gameOver.tail.frameIntervalMs.median, 100);
  assert.equal(gameOver.tail.captureMs.median, 9);
  assert.equal(gameOver.tail.pulses.domHoldMs.median, 30);
  assert.equal(gameOver.tail.pulses.decisionToDownSentMs.median, 3);
  assert.equal(stopped.end, 'session-stop');
  assert.equal(stopped.tail.pulses.domHoldMs.median, 30);
  assert.equal(stopped.tail.pulses.domDownToObservationMs.n, 0);
});

function debuggerHarness(input, authorization, storage) {
  const log = [];
  const listeners = {};
  const event = name => ({ addListener(fn) { listeners[name] = fn; } });
  const sender = { tab: { id: 1 }, frameId: 0, url: 'https://waflash.org/2825' };
  const request = (type, fields) => new Promise(resolve => {
    listeners.runtime({ type, id: 'test-session', ...fields }, sender, resolve);
  });
  let pressed;
  let stopped;
  const down = new Promise(resolve => { pressed = resolve; });
  const done = new Promise(resolve => { stopped = resolve; });
  load('background.js', {
    ...workerScripts,
    URL, AbortController, performance, setTimeout, clearTimeout,
    chrome: {
      runtime: { onMessage: event('runtime'), getManifest: () => ({ version: '0.4.6' }) },
      storage: { local: storage },
      windows: { onFocusChanged: event('window-focus') },
      tabs: {
        get: async () => ({ active: true, windowId: 1, url: sender.url }),
        async sendMessage(id, message) {
          if (message.type === 'STORK_LAYOUT') return { geometry: {}, player: true };
          if (message.type === 'STORK_FRAME') return typeof input === 'function' ? input() : input;
          if (message.type === 'STORK_AUTHORIZE') return authorization;
          if (message.type === 'STORK_STOPPED') {
            log.push(message.type);
            stopped(message.reason);
          }
        },
        onActivated: event('activated'),
        onUpdated: event('updated'),
        onRemoved: event('removed')
      },
      debugger: {
        onDetach: event('detached'),
        onEvent: event('debugger-event'),
        attach: async () => { log.push('attach'); },
        detach: async () => { log.push('detach'); },
        async sendCommand(target, method, params) {
          log.push(params.type);
          if (['rawKeyDown', 'mousePressed'].includes(params.type)) pressed();
        }
      }
    }
  });
  return {
    log, down, done, request,
    start: fields => request('STORK_START', fields),
    stop: () => request('STORK_STOP'),
    changeTab: () => listeners.activated({ tabId: 2, windowId: 1 }),
    changeWindow: id => listeners['window-focus'](id),
    detach: reason => listeners.detached({ tabId: 1 }, reason),
    pageFocus: (type, fields) => listeners.runtime({
      type: 'STORK_FOCUS_EVENT', id: 'test-session', event: { type, ...fields }
    }, sender, () => {})
  };
}

function memoryStorage() {
  const entries = {};
  return {
    async set(values) { Object.assign(entries, structuredClone(values)); },
    async get(key) { return structuredClone(key == null ? entries : { [key]: entries[key] }); }
  };
}

test('focus trace attributes tab stop and preserves key release order', async () => {
  const game = debuggerHarness({ action: -1, holdMs: 200 }, null, memoryStorage());
  await game.start({ focusDiagnostics: { at: 1000, visibility: 'visible', hasFocus: true } });
  await game.down;
  game.changeWindow(2);
  game.pageFocus('window.blur', { at: 1001, visibility: 'visible', hasFocus: false });
  game.pageFocus('document.visibilitychange', { at: 1002, visibility: 'hidden', hasFocus: false });
  game.changeTab();
  await game.done;
  const { trace } = await game.request('STORK_FOCUS_TRACE');
  assert.equal(trace.runId, 'test-session:1');
  assert.deepEqual(Array.from(trace.events, event => event.type), [
    'page.start', 'debugger.attached', 'windows.onFocusChanged', 'window.blur',
    'document.visibilitychange', 'tabs.onActivated', 'extension.stop',
    'debugger.detach-requested', 'debugger.detached'
  ]);
  assert.equal(trace.events[3].at, 1001);
  assert.equal(trace.events[4].hasFocus, false);
  assert.equal(trace.events[6].source, 'tabs.onActivated');
  assert.deepEqual(game.log, ['attach', 'rawKeyDown', 'keyUp', 'detach', 'STORK_STOPPED']);
});

test('focus trace distinguishes external debugger detach from a tab stop', async () => {
  const game = debuggerHarness({ action: 1, holdMs: 200 }, null, memoryStorage());
  await game.start({ focusDiagnostics: { at: 1000, visibility: 'visible', hasFocus: true } });
  await game.down;
  game.detach('canceled_by_user');
  await game.done;
  const { trace } = await game.request('STORK_FOCUS_TRACE');
  const match = trace.events.slice(-2);
  assert.equal(match[0].type, 'debugger.onDetach');
  assert.equal(match[0].reason, 'canceled_by_user');
  assert.equal(match[1].source, 'debugger.onDetach');
  assert.deepEqual(game.log, ['attach', 'rawKeyDown', 'keyUp', 'STORK_STOPPED']);
});

test('focus trace bounds storage and records sender occurrence separately from receipt order', async () => {
  const storage = memoryStorage();
  const log = workerScripts.__storkAutopilotFocusTrace.create(storage, () => 2000);
  log.start('run', 7, { at: 1000, visibility: 'visible', hasFocus: true });
  log.page('run', 8, { type: 'window.focus', at: 950 });
  for (let i = 0; i < 132; i++) log.record('run', 'tabs.onActivated');
  log.page('run', 7, { type: 'window.blur', at: 1002, visibility: 'visible', hasFocus: false });
  const trace = await log.read('run', 7);
  assert.equal(trace.events.length, 128);
  assert.equal(trace.dropped, 6);
  assert.equal(trace.events[0].type, 'page.start');
  assert.equal(trace.events.at(-1).at, 1002);
  assert.equal(trace.events.at(-1).receivedAt, 2000);
  assert.equal(trace.events.at(-1).sequence, 134);
  assert.equal(await log.read('run', 8), null);
  await new Promise(resolve => setImmediate(resolve));
  const persisted = await workerScripts.__storkAutopilotFocusTrace.create(storage).read('', 7);
  assert.equal(persisted.events.at(-1).sequence, 134);
});

test('recording starts on walking and no longer captures a score image', async () => {
  const game = contentHarness();
  game.press('single');
  assert.equal((await game.see('ready')).roundEvent, undefined);
  const started = await game.see('walking');
  assert.equal(started.roundEvent.type, 'start');
  assert.equal(started.roundEvent.controllerVersion, 'v0.9.1');
  assert.equal((await game.see('over')).roundEvent, undefined);
  const completed = await game.see('over');
  assert.equal(completed.stop, true);
  assert.equal(completed.roundEvent.type, 'game_over');
  assert.equal(completed.roundEvent.evidence, undefined);
  assert.equal(completed.roundEvent.distanceM, undefined);
});

test('confirmed game over persists before continuous retry and a later focus loss stays separate', async () => {
  const storage = memoryStorage();
  const round = (number, at) => ({
    type: 'start', round: number, at, mode: 'crossing', controllerVersion: 'v0.9.1'
  });
  const replies = [
    { roundEvent: round(1, 1000) },
    { command: 'retry', roundEvent: { type: 'game_over', at: 2000, evidence: 'data:image/png;base64,AA==' } },
    { roundEvent: round(2, 3000) },
    { stop: true, reason: 'Game lost keyboard focus - safe stop' }
  ];
  const harness = debuggerHarness(() => replies.shift(), { x: 600, y: 165 }, storage);
  await harness.start();
  await harness.down;
  const duringRetry = (await harness.request('STORK_RUNS_LIST')).records;
  assert.equal(duringRetry.length, 1);
  assert.equal(duringRetry[0].endType, 'confirmed_game_over');
  await harness.done;
  const { records } = await harness.request('STORK_RUNS_LIST');
  assert.deepEqual(Array.from(records, r => [r.runId, r.endType, r.distanceKind, r.distanceStatus]), [
    ['test-session:1', 'confirmed_game_over', 'final', 'not_collected'],
    ['test-session:2', 'focus_loss', 'partial', 'not_collected']
  ]);
  assert.equal(records[0].endedAt, 2000);
  assert.equal(records[0].extensionVersion, '0.4.6');
  assert.equal(records[0].distanceM, null);
});

test('round CSV retains 125 runs across store instances and only final verified distances count toward the best', async () => {
  const storage = memoryStorage();
  const writer = runLog.createStore(storage);
  for (let i = 1; i <= 125; i++) {
    await writer.put({
      runId: 'test:' + i, round: i, startedAt: i * 1000, endedAt: i < 125 ? i * 1000 + 5 : null,
      endType: i < 124 ? 'confirmed_game_over' : i === 124 ? 'tracking_failure' : 'in_progress',
      distanceKind: i < 124 ? 'final' : i === 124 ? 'partial' : undefined,
      distanceStatus: 'unverified', distanceM: null
    });
  }
  const reader = runLog.createStore(storage);
  await reader.setDistance('test:1', '0');
  await reader.setDistance('test:123', '200,5');
  await reader.setDistance('test:124', '250');
  await assert.rejects(reader.setDistance('test:125', '250'), /finished round/);
  await assert.rejects(reader.setDistance('test:1', '2e2'), /numeric distance/);
  const reopened = await reader.list(new Set());
  assert.equal(reopened.length, 125);
  assert.equal(reopened[124].endType, 'interrupted');
  assert.equal(reopened[124].endedAt, null);
  assert.equal(runLog.bestDistance(reopened), 200.5);
  assert.equal(runLog.bestDistance([]), null);
  const [header, ...rows] = runLog.csv(reopened).trim().split('\r\n');
  const column = name => header.split(',').indexOf(name);
  assert.equal(rows[0].split(',')[column('distanceM')], '0');
  assert.equal(rows[1].split(',')[column('distanceM')], '');
  assert.equal(rows.at(-2).split(',')[column('distanceM')], '250');
  assert.equal(rows.at(-1).split(',')[column('bestDistanceM')], '200.5');
});

test('user stop releases a held key before debugger detach', async () => {
  const harness = debuggerHarness({ action: -1, holdMs: 65 });
  await harness.start();
  await harness.down;
  await harness.stop();
  assert.deepEqual(harness.log, ['attach', 'rawKeyDown', 'keyUp', 'detach', 'STORK_STOPPED']);
});

test('user stop releases a timed pulse before debugger detach', async () => {
  const harness = debuggerHarness({ action: -1, holdMs: 32, timedPulse: true });
  await harness.start();
  await harness.down;
  await harness.stop();
  assert.deepEqual(harness.log, ['attach', 'rawKeyDown', 'keyUp', 'detach', 'STORK_STOPPED']);
});

test('tab change releases a held click before debugger detach', async () => {
  const harness = debuggerHarness({ command: 'retry' }, { x: 600, y: 165 });
  await harness.start();
  await harness.down;
  harness.changeTab();
  assert.match(await harness.done, /inactive/);
  assert.deepEqual(harness.log, ['attach', 'mousePressed', 'mouseReleased', 'detach', 'STORK_STOPPED']);
});

test('an unverified retry target stops without ever sending mouse input', async () => {
  const harness = debuggerHarness({ command: 'retry' }, null);
  await harness.start();
  assert.match(await harness.done, /position or keyboard focus/);
  assert.deepEqual(harness.log, ['attach', 'detach', 'STORK_STOPPED']);
});


test('Chrome debugger arrow pulses include timing and unique IDs', async () => {
  const events = [];
  const listeners = () => ({ addListener() {} });
  const source = readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');
  let clock = 1000;
  const scope = {
    ...workerScripts,
    chrome: {
      runtime: { onMessage: listeners() },
      tabs: { onActivated: listeners(), onUpdated: listeners(), onRemoved: listeners() },
      debugger: {
        onDetach: listeners(),
        onEvent: listeners(),
        sendCommand: async (_, method, params) => { events.push({ method, ...params }); }
      }
    },
    Date: { now: () => (clock += 22) },
    setTimeout: fn => { Promise.resolve().then(fn); return 1; },
    clearTimeout() {}
  };
  vm.runInNewContext(source + '\nglobalThis.__testPress = press;', scope);
  const signal = { aborted: false, addEventListener() {}, removeEventListener() {} };
  const s = { pulseId: 0, target: { tabId: 1 }, abort: { signal } };
  const first = await scope.__testPress(s, 'ArrowRight', 82);
  const second = await scope.__testPress(s, 'ArrowLeft', 70);
  assert.equal(first.id, 1);
  assert.equal(first.action, 1);
  assert.equal(second.id, 2);
  assert.equal(second.action, -1);
  assert.equal(first.actualMs, first.keyUpAt - first.keyDownAt);
  assert.equal(second.actualMs, second.keyUpAt - second.keyDownAt);
  assert.deepEqual(events.map(event => event.type),
    ['rawKeyDown', 'keyUp', 'rawKeyDown', 'keyUp']);
  assert.ok(source.includes('Math.min(82, Math.max(15,'));
});

test('short pulse deadline absorbs acknowledgement delay and coarse timer lateness', async () => {
  const listeners = () => ({ addListener() {} });
  const source = readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');
  const waits = [];
  let clock = 1000;
  let downAck = 4;
  const scope = {
    ...workerScripts,
    chrome: {
      runtime: { onMessage: listeners() },
      tabs: { onActivated: listeners(), onUpdated: listeners(), onRemoved: listeners() },
      debugger: {
        onDetach: listeners(), onEvent: listeners(),
        sendCommand: async (_, method, params) => { clock += params.type === 'rawKeyDown' ? downAck : 1; }
      }
    },
    Date: { now: () => clock }, performance: { now: () => clock },
    setTimeout: (fn, ms) => {
      waits.push(ms);
      queueMicrotask(() => { clock += ms + (ms >= 30 ? 8 : 1); fn(); });
      return 1;
    },
    clearTimeout() {}
  };
  vm.runInNewContext(source + '\nglobalThis.__testExecute = execute;', scope);
  const s = { pulseId: 0, target: { tabId: 1 }, abort: new AbortController() };
  const ordinary = await scope.__testExecute(s, { action: -1, holdMs: 32 }, 500);
  assert.equal(ordinary.keyUpSentAt - ordinary.keyDownAt, 44);
  assert.deepEqual(waits.splice(0), [32]);

  const timed = await scope.__testExecute(s, { action: -1, holdMs: 32, timedPulse: true }, 600);
  assert.equal(timed.keyUpSentAt - timed.keyDownAt, 33);
  assert.deepEqual(waits.splice(0), [20, 7]);

  downAck = 34;
  const overdue = await scope.__testExecute(s, { action: 1, holdMs: 32, timedPulse: true }, 700);
  assert.equal(overdue.keyUpSentAt - overdue.keyDownAt, 34);
  assert.deepEqual(waits, []);
});


function poseFrame(hx=267, hy=130, bx=226, by=202, body=true) {
  const width=480, height=300;
  const data=new Uint8ClampedArray(width*height*4).fill(255);
  if(body){
    const rx=40, ry=22;
    for(let y=Math.max(0,by-26);y<Math.min(height,by+26);y++){
      for(let x=Math.max(0,bx-45);x<Math.min(width,bx+45);x++){
        const d=Math.hypot((x-bx)/rx,(y-by)/ry);
        if(d>.87 && d<1.12){
          const i=4*(y*width+x);
          data[i]=data[i+1]=data[i+2]=0;
        }
      }
    }
  }
  return { data };
}

test('pose sensor finds enclosed torso and ignores empty screen and unenclosed background', () => {
  const pose = load('pose.js').__storkAutopilotPose;
  const head={x:267/480,y:130/300};
  const body=pose.detectBody(poseFrame(),head);
  assert.ok(body,'expected white enclosed torso');
  assert.ok(Math.abs(body.x-226/480)<.015);
  assert.ok(Math.abs(body.y-202/300)<.015);
  assert.equal(pose.detectBody(poseFrame(267,130,226,202,false),head),null);
});

test('head recheck requires a recent calibrated and continuous torso with upright geometry', () => {
  const tracker = load('pose.js').__storkAutopilotPose.createPoseTracker();
  const previous = { x: 267 / 480, y: 130 / 300 };
  const head = { x: 286 / 480, y: 147 / 300 };
  const image = poseFrame();
  assert.equal(tracker.recheckHead(image, head, 1000), null);
  for (let i = 0; i < 6; i++) tracker.observe(image, previous, 1000 + i * 85);
  assert.ok(tracker.recheckHead(image, head, 1510));
  assert.equal(tracker.recheckHead(image, head, 1550), null);
  assert.equal(tracker.recheckHead(poseFrame(267, 130, 250, 202), head, 1510), null);
  assert.equal(tracker.recheckHead(poseFrame(267, 130, 226, 202, false), head, 1510), null);
  assert.equal(tracker.recheckHead(image, { ...head, y: .67 }, 1510), null);
  tracker.missing();
  assert.equal(tracker.recheckHead(image, head, 1510), null);
});

test('pose calibration uses body-relative angle, not camera-relative head X', () => {
  const tracker=load('pose.js').__storkAutopilotPose.createPoseTracker();
  const originalHead={x:267/480,y:130/300};
  let p;
  for(let i=0;i<6;i++){
    p=tracker.observe(poseFrame(),originalHead,1000+i*85);
    if(i<5)assert.equal(p.calibrated,false);
  }
  assert.equal(p.calibrated,true);
  assert.ok(Math.abs(p.signal.x-.54)<.001);
  // When both head and torso translate by 20 pixels, the relative angle stays
  // constant even though absolute head X has changed significantly.
  const translation=tracker.observe(poseFrame(287,130,246,202),
    {x:287/480,y:130/300},1510);
  assert.ok(Math.abs(translation.signal.x-.54)<.003);
  // Tilting only the head right changes the sensed angle and calls for a
  // corrective left pulse from the unchanged fixed controller.
  const lean=tracker.observe(poseFrame(330,130,246,202),
    {x:330/480,y:130/300},1600);
  assert.ok(lean.signal.x>.56);
  const controller=policy.create();
  assert.equal(controller.step(lean.signal,1600).action,-1);
});

test('pose tracking loss preserves the initial neutral reference until a new run', () => {
  const tracker=load('pose.js').__storkAutopilotPose.createPoseTracker();
  const head={x:267/480,y:130/300};
  let initial;
  for(let i=0;i<6;i++)initial=tracker.observe(poseFrame(),head,1000+i*90);
  assert.equal(initial.calibrated,true);
  const reference=initial.reference;
  tracker.missing();tracker.missing();tracker.missing();
  // A different head angle after reacquisition must produce a correction,
  // not silently become the new target orientation.
  const shiftedHead={x:310/480,y:130/300};
  const fresh=tracker.observe(poseFrame(310,130,226,202),shiftedHead,1800);
  assert.equal(fresh.calibrated,true);
  assert.equal(fresh.reference,reference);
  assert.ok(fresh.signal.x>0.57);
  // A large timestamp gap cannot reset neutral pose either.
  const delayed=tracker.observe(poseFrame(310,130,226,202),shiftedHead,2500);
  assert.equal(delayed.reference,reference);
  // A new game explicitly resets the target to allow a new ready-pose fit.
  tracker.reset();
  const newRun=tracker.observe(poseFrame(),head,3000);
  assert.equal(newRun.calibrated,false);
  assert.equal(newRun.signal,null);
});

test('pose calibration restarts after incomplete startup observations', () => {
  const tracker=load('pose.js').__storkAutopilotPose.createPoseTracker();
  const head={x:267/480,y:130/300};
  for(let i=0;i<3;i++)assert.equal(
    tracker.observe(poseFrame(),head,1000+i*80).calibrated,false
  );
  tracker.missing();tracker.missing();tracker.missing();
  let result;
  for(let i=0;i<5;i++){
    result=tracker.observe(poseFrame(),head,1600+i*80);
    assert.equal(result.calibrated,false);
  }
  result=tracker.observe(poseFrame(),head,2000);
  assert.equal(result.calibrated,true);
});

test('pose-mode control and head-mode fallback are distinct and safe', async () => {
  const legacy=policy;
  const modeHead=legacy.create().step({x:.60,y:.49},1000);
  const poseHead=legacy.create().step({x:.48,y:.49},1000);
  assert.equal(modeHead.action,-1);
  assert.equal(poseHead.action,1);
  // Both use the retained fixed equations. A sensor loss must use the
  // continuously updated head controller, not a stale body-angle derivative.
  const probe=legacy.create();
  probe.step({x:.57,y:.49},1000);
  probe.missing();
  const after=probe.step({x:.57,y:.49},1200);
  assert.ok(Number.isFinite(after.projected));
});


test('content mode can use body angle then immediately fall back to warmed head control', async () => {
  const game=contentHarness({mode:'pose',bodyAvailable:true,headX:0.60});
  game.press('continuous');
  await game.see('walking');
  const tilt=await game.see('walking');
  assert.equal(tilt.action,1,'pose signal should command right');
  game.setBodyAvailable(false);
  const fallback=await game.see('walking');
  assert.equal(fallback.action,-1,'without torso it must use the warm head policy');
  game.setBodyAvailable(true);
  const restored=await game.see('walking');
  assert.equal(restored.action,1,'when body is valid it may resume pose mode');
});


test('WAFlash horizon compensation changes only forecast latency, not the fixed braking model', () => {
  const raw=load('control.js').__storkAutopilotFixedCore;
  const noComp=raw.create(), extraComp=raw.create();
  const base={ ...policy.settings, latencyCompensationMs:0 };
  const tuned={ ...policy.settings, latencyCompensationMs:100 };
  const xs=[0.54,0.55,0.561,0.573,0.567,0.557,0.548,0.544];
  const snapshots=[];
  for(let i=0;i<xs.length;i++){
    const input={t:1000+i*100,x:xs[i],y:0.49,stageLeft:0,stageWidth:1,
      velocity:0,quality:3};
    const a=noComp.step({...input,settings:base});
    const b=extraComp.step({...input,settings:tuned});
    assert.equal(b.latencyMs-a.latencyMs,100,'horizon delta '+i);
    assert.equal(a.stopping,b.stopping,'braking estimate unchanged');
    assert.equal(a.estimatedAcceleration,b.estimatedAcceleration,'acceleration unchanged');
    assert.equal(a.deadzone,b.deadzone,'deadzone unchanged');
    assert.equal(a.speed,b.speed,'velocity estimator unchanged');
    assert.ok(Math.abs((b.projected-a.projected)-a.speed*0.100)<1e-10,
      'forecast delta must equal speed * extra delay');
    snapshots.push(a);
  }
  assert.ok(snapshots.some(p=>p.speed!==0));
});

test('zero compensation is strictly backwards-compatible and offset remains capped', () => {
  const raw=load('control.js').__storkAutopilotFixedCore;
  const nominal=raw.create(), zero=raw.create(), huge=raw.create();
  const settings={gain:8,damping:1.1,center:0.54,invert:false};
  for(let i=0;i<5;i++){
    const input={t:1000+i*101,x:.54+i*.004,y:.5,stageLeft:0,stageWidth:1,
      velocity:0,quality:3,
      lastInput:i>0 ? {id:i,action:-1,keyDownAt:999+(i-1)*101+20,
        keyUpAt:999+(i-1)*101+60,actualMs:40}:null};
    const a=nominal.step({...input,settings});
    const b=zero.step({...input,settings:{...settings,latencyCompensationMs:0}});
    assert.deepEqual(JSON.parse(JSON.stringify(a)),JSON.parse(JSON.stringify(b)));
    const c=huge.step({...input,settings:{...settings,latencyCompensationMs:9999}});
    assert.ok(c.latencyMs<=300);
    assert.ok(c.latencyMs-a.latencyMs<=120);
  }
});

test('continuous running stops after the selected number of confirmed rounds', async () => {
  const game = contentHarness({ mode: 'crossing-stream-wait' });
  game.setRecording({ save: true, saveImages: false, maxRounds: 2 });
  game.press('continuous');
  assert.equal(game.requests[0].recordingOptions.targetRounds, 2);
  assert.equal(game.requests[0].recordingOptions.save, true);
  await game.see('walking');
  await game.see('over');
  const first = await game.see('over');
  assert.equal(first.command, 'retry');
  assert.equal(first.roundEvent.type, 'game_over');
  assert.ok(await game.authorize('retry'));
  await game.see('ready');
  assert.equal((await game.see('ready', 800)).command, 'space');
  assert.ok(await game.authorize('space'));
  await game.see('walking');
  await game.see('over');
  const last = await game.see('over');
  assert.equal(last.stop, true);
  assert.equal(last.roundEvent.type, 'game_over');
  assert.match(last.reason, /Completed 2 rounds/);
  assert.equal(game.count(), 'Completed rounds: 2');
});

test('saving can be disabled independently of the balancing and retry policy', async () => {
  const game = contentHarness({ mode: 'crossing-head-recheck' });
  game.setRecording({ save: false, maxRounds: 5 });
  game.press('continuous');
  assert.equal(game.requests[0].recordingOptions.save, false);
  assert.equal(game.requests[0].recordingOptions.targetRounds, 5);
  assert.equal((await game.see('walking')).roundEvent.mode, 'crossing-head-recheck');
  await game.see('over');
  const over = await game.see('over');
  assert.equal(over.command, 'retry');
  assert.equal(over.roundEvent.type, 'game_over');
});


test('automatic recording includes head rejection stages without arming detailed frame CSV', async () => {
  const game = contentHarness({
    mode: 'crossing-head-recheck', headRejectStage: 'eye'
  });
  game.press('continuous');
  await game.see('walking');
  await game.see('walking', 80, false);
  await game.see('walking', 80, true);
  await game.see('over');
  const finished = await game.see('over');
  assert.equal(finished.roundEvent.type, 'game_over');
  assert.equal(finished.roundEvent.metrics.headMisses, 1);
  assert.equal(finished.roundEvent.metrics.headRejectStages.eye, 1);
  assert.ok(finished.roundEvent.metrics.tail.length > 0);
  game.finish('User stopped');
  const csv = await game.export();
  assert.doesNotMatch(csv, /headRejectStage/);
});

test('the single visible archive control downloads time-based records then clears after confirmation', async () => {
  const completed = {
    runId: 'archive-test:1', startedAt: 1000, endedAt: 81200,
    endType: 'confirmed_game_over', mode: 'crossing-head-recheck',
    metrics: { headMisses: 3, focusBlurs: 0 }
  };
  const game = contentHarness({ records: [completed], confirmArchive: true, panelDefault: true });
  const csv = await game.saveBatch();
  assert.ok(typeof csv === 'string', 'download missing: ' + game.saveStatus() +
    ' requests=' + JSON.stringify(game.requests));
  assert.match(csv, /durationSec/);
  assert.match(csv, /80\.2/);
  assert.match(csv, /headMisses/);
  assert.match(game.saveLabel(), /Clear/);
  assert.equal(game.batchRecords().length, 1);
  await game.saveBatch();
  assert.equal(game.batchRecords().length, 0);
  assert.match(game.saveStatus(), /cleared/);
});
