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
});

test('balance control brakes in either direction and clears stale velocity', () => {
  const left = policy.create();
  assert.equal(left.step({ x: 0.54 }, 0).action, 0);
  assert.equal(left.step({ x: 0.56 }, 70).action, -1);
  assert.equal(left.step({ x: 0.55 }, 600).action, 0);
  const right = policy.create();
  right.step({ x: 0.54 }, 0);
  const correction = right.step({ x: 0.52 }, 70);
  assert.equal(correction.action, 1);
  assert.ok(correction.holdMs >= 15 && correction.holdMs <= 58);
});

function contentHarness(options = {}) {
  let now = 1000;
  let screen;
  let hasHead = true;
  let player = null;
  let runtimeListener;
  let runId;
  const controls = new Map();
  const stage = { element: {}, rect: { left: 30, top: 10, width: 480, height: 300 } };
  const document = {
    hidden: false,
    addEventListener() {},
    documentElement: { appendChild() {} },
    createElement(tag) {
      if (tag === 'div') {
        return {
          style: {},
          attachShadow() { return this.shadowRoot; },
          shadowRoot: {
            getElementById(id) {
              if (!controls.has(id)) {
                controls.set(id, {
                  value: id === 'policy' ? (options.mode || 'predictive') : undefined,
                  addEventListener(event, fn) { this[event] = fn; }
                });
              }
              return controls.get(id);
            }
          }
        };
      }
      return {
        getContext() {
          return { fillRect() {}, drawImage() {}, getImageData: () => ({ screen, hasHead }) };
        }
      };
    }
  };
  stage.element.scrollIntoView = () => {};
  stage.element.focus = () => { document.activeElement = stage.element; };
  const mockVision = {
    width: vision.width,
    height: vision.height,
    discoverStage: () => stage,
    playerButton: () => player,
    pointOn: () => true,
    retryPoint: vision.retryPoint,
    scene: pixels => pixels.screen,
    createTracker: () => ({ find: pixels => pixels.hasHead ? { x: 0.57, y: 0.49 } : null })
  };
  load('content.js', {
    document, innerWidth: 640, innerHeight: 450, window: { addEventListener() {} },
    location: { origin: 'https://waflash.org', pathname: '/2825' },
    crypto: { randomUUID: () => 'test-session' },
    Date: { now: () => now },
    atob, Blob,
    createImageBitmap: async () => ({ width: 640, height: 450, close() {} }),
    __storkAutopilotVision: mockVision, __storkAutopilotCore: policy,
    __storkAutopilotMetrics: options.metrics,
    chrome: { runtime: {
      sendMessage: async request => { runId = request.id; return { ok: true }; },
      onMessage: { addListener(fn) { runtimeListener = fn; } }
    } }
  });

  function message(type, details) {
    return new Promise(resolve => runtimeListener({ id: runId, type, ...details }, {}, resolve));
  }

  return {
    press: mode => controls.get(mode).click(),
    count: () => controls.get('count').textContent,
    setPlayer: point => { player = point; },
    authorize: command => message('STORK_AUTHORIZE', { command }),
    async see(next, advance = 100, track = true) {
      screen = next;
      hasHead = track;
      now += advance;
      const { geometry } = await message('STORK_LAYOUT');
      return message('STORK_FRAME', { geometry, capturedAt: now, frame: 'AA==' });
    }
  };
}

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
  assert.equal((await game.see('walking')).action, -1);
  assert.equal((await game.see('walking', 100, false)).action, undefined);
  assert.equal((await game.see('over')).command, undefined);
  assert.equal((await game.see('over')).command, 'retry');

  const retry = await game.authorize('retry');
  assert.equal(retry.x, 30 + 480 * vision.retryPoint.x);
  assert.equal(retry.y, 10 + 300 * vision.retryPoint.y);
  assert.equal((await game.see('over', 900)).command, undefined);
  assert.equal((await game.see('ready')).command, undefined);
  assert.equal((await game.see('ready', 800)).command, 'space');
  assert.equal(game.count(), '완료한 판 1');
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
  assert.equal(game.count(), '완료한 판 1');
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

function debuggerHarness(input, authorization) {
  const log = [];
  const listeners = {};
  const event = name => ({ addListener(fn) { listeners[name] = fn; } });
  const sender = { tab: { id: 1 }, frameId: 0, url: 'https://waflash.org/2825' };
  const request = type => new Promise(resolve => {
    listeners.runtime({ type, id: 'test-session' }, sender, resolve);
  });
  let pressed;
  let stopped;
  const down = new Promise(resolve => { pressed = resolve; });
  const done = new Promise(resolve => { stopped = resolve; });
  load('background.js', {
    URL, AbortController, setTimeout, clearTimeout,
    chrome: {
      runtime: { onMessage: event('runtime') },
      tabs: {
        get: async () => ({ active: true, windowId: 1, url: sender.url }),
        async sendMessage(id, message) {
          if (message.type === 'STORK_LAYOUT') return { geometry: {}, player: true };
          if (message.type === 'STORK_FRAME') return input;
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
    log, down, done,
    start: () => request('STORK_START'),
    stop: () => request('STORK_STOP'),
    changeTab: () => listeners.activated({ tabId: 2, windowId: 1 })
  };
}

test('user stop releases a held key before debugger detach', async () => {
  const harness = debuggerHarness({ action: -1, holdMs: 65 });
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
  assert.match(await harness.done, /비활성화/);
  assert.deepEqual(harness.log, ['attach', 'mousePressed', 'mouseReleased', 'detach', 'STORK_STOPPED']);
});

test('an unverified retry target stops without ever sending mouse input', async () => {
  const harness = debuggerHarness({ command: 'retry' }, null);
  await harness.start();
  assert.match(await harness.done, /위치 또는 포커스/);
  assert.deepEqual(harness.log, ['attach', 'detach', 'STORK_STOPPED']);
});


test('predictive policy preserves neutral control, direction, and bounded pulses', () => {
  const controller = policy.create('predictive');
  assert.equal(controller.step({ x: 0.54 }, 0).action, 0);
  const correction = controller.step({ x: 0.60 }, 100);
  assert.equal(correction.action, -1);
  assert.ok(correction.holdMs >= 16 && correction.holdMs <= 62);
  const opposite = policy.create('predictive').step({ x: 0.48 }, 0);
  assert.equal(opposite.action, 1);
  assert.ok(opposite.holdMs <= 62);
  assert.equal(policy.create('baseline').step({ x: 0.54 }, 0).action, 0);
});

test('predictive policy coasts during convergence and limits rapid reversals', () => {
  const coasting = policy.create('predictive');
  coasting.step({ x: 0.64 }, 0);
  const quiet = coasting.step({ x: 0.59 }, 100);
  assert.equal(quiet.action, 0);
  assert.equal(quiet.coast, true);

  const avoiding = policy.create('predictive');
  avoiding.step({ x: 0.54 }, 0);
  assert.equal(avoiding.step({ x: 0.61 }, 100).action, -1);
  const blocked = avoiding.step({ x: 0.51 }, 160);
  assert.equal(blocked.action, 0);
  assert.equal(blocked.flipSuppressed, true);
  assert.equal(blocked.flipsAvoided, 1);
});

test('predictive controller does not reuse stale, discontinuous or missing-frame velocity', () => {
  const controller = policy.create('predictive');
  controller.step({ x: 0.54 }, 1000);
  assert.equal(controller.step({ x: 0.58 }, 1100).velocityValid, true);
  const missed = controller.step({ x: 0.57 }, 1200, true);
  assert.equal(missed.velocityValid, false);
  assert.equal(missed.speed, 0);
  const stale = controller.step({ x: 0.60 }, 1600);
  assert.equal(stale.velocityValid, false);
  assert.equal(stale.speed, 0);
  assert.throws(() => controller.step({ x: NaN }, 1700), /Invalid head/);
});

test('local metrics separate observed gameovers from interruptions and export inspectable CSV', () => {
  const metrics = load('metrics.js').__storkAutopilotMetrics;
  metrics.beginRun('baseline', 1000);
  metrics.record(1000, { x: 0.54, y: 0.49 });
  metrics.record(1100, { x: 0.57, y: 0.50 }, { action: -1, holdMs: 32, speed: 0.2, projected: 0.05 });
  metrics.record(1200, null);
  metrics.finishRun('gameover', 1800);
  metrics.beginRun('predictive', 2000);
  metrics.record(2100, { x: 0.55 }, { action: 0, coast: true });
  metrics.finishRun('interrupted', 2300);
  assert.equal(metrics.snapshot().policies.baseline.completed, 1);
  assert.equal(metrics.snapshot().policies.predictive.completed, 0);
  assert.equal(metrics.snapshot().runs, 2);
  assert.match(metrics.csv('runs'), /baseline,gameover,0\.8,3,1,1/);
  assert.match(metrics.csv('runs'), /predictive,interrupted/);
  assert.match(metrics.csv('frames'), /headX,headY,speed,projected/);
  assert.match(metrics.csv('runs'), /metres/); // intentionally blank, not fabricated
});

test('selected controller is used for an entire run and completion is counted locally', async () => {
  const metrics = load('metrics.js').__storkAutopilotMetrics;
  const game = contentHarness({ mode: 'baseline', metrics });
  game.press('single');
  await game.see('walking');
  await game.see('walking');
  await game.see('over');
  const finished = await game.see('over');
  assert.equal(finished.stop, true);
  assert.equal(metrics.snapshot().policies.baseline.completed, 1);
  assert.equal(metrics.snapshot().policies.predictive.completed, 0);
});


test('20-run A/B schedule assigns ten runs per policy without contaminating baseline', () => {
  const sequence = Array.from({ length: 20 }, (_, index) => policy.assignedMode(index));
  assert.deepEqual(sequence.slice(0, 5), Array(5).fill('baseline'));
  assert.deepEqual(sequence.slice(5, 15), Array(10).fill('predictive'));
  assert.deepEqual(sequence.slice(15), Array(5).fill('baseline'));
  assert.throws(() => policy.assignedMode(20), /ABBA index/);
});

test('A/B continuous mode records its first run under the baseline policy', async () => {
  const metrics = load('metrics.js').__storkAutopilotMetrics;
  const game = contentHarness({ mode: 'abba20', metrics });
  game.press('continuous');
  await game.see('walking');
  await game.see('walking');
  await game.see('over');
  const retry = await game.see('over');
  assert.equal(retry.command, 'retry');
  assert.equal(metrics.snapshot().policies.baseline.completed, 1);
  assert.equal(metrics.snapshot().policies.predictive.completed, 0);
  assert.equal(game.count(), '완료한 판 1');
});
