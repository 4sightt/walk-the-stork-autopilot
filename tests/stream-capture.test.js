'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function harness({ unsupported = false, streamDuringShot, deferFirstShot = false, scheduledFrame } = {}) {
  let now = 1100;
  const commands = [];
  const listeners = {};
  const on = name => ({ addListener(fn) { listeners[name] = fn; } });
  let started;
  let complete;
  const shotStarted = new Promise(resolve => { started = resolve; });
  const context = {
    importScripts() {},
    __storkAutopilotRunLog: {},
    Date: { now: () => now },
    setTimeout: (fn, ms) => setImmediate(() => {
      const wakeAt = now + ms;
      if (scheduledFrame && wakeAt >= scheduledFrame.receivedAt) {
        now = scheduledFrame.receivedAt;
        frame(scheduledFrame.capturedAt);
        scheduledFrame = null;
      }
      now = wakeAt;
      fn();
    }),
    clearTimeout: clearImmediate,
    chrome: {
      runtime: { onMessage: on('message') },
      debugger: {
        onDetach: on('detach'),
        onEvent: on('event'),
        async sendCommand(_, method, params) {
          commands.push([method, params]);
          if (method === 'Page.startScreencast' && unsupported) throw new Error('unsupported');
          if (method === 'Page.captureScreenshot') {
            if (deferFirstShot && !complete) {
              const blocked = new Promise(resolve => { complete = resolve; });
              started();
              await blocked;
              return { data: 'screenshot' };
            }
            now += 68;
            if (streamDuringShot) {
              frame(now - streamDuringShot.age, streamDuringShot.metadata, 'late-stream');
            }
            return { data: 'screenshot' };
          }
        },
        async detach() { commands.push(['detach']); }
      },
      tabs: {
        onActivated: on('activated'), onUpdated: on('updated'), onRemoved: on('removed'),
        sendMessage: async (_, message) => { commands.push([message.type]); }
      }
    }
  };
  const src = readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');
  vm.runInNewContext(src + '\nglobalThis.testApi = { captureFrame, close, sessions };', context);
  const { captureFrame, close, sessions } = context.testApi;
  const session = { target: { tabId: 1 }, attached: true, abort: new AbortController() };
  sessions.set(1, session);
  function frame(time, changes = {}, data = 'stream') {
    listeners.event({ tabId: 1 }, 'Page.screencastFrame', {
      data, sessionId: 3,
      metadata: { timestamp: time / 1000, deviceWidth: 1328, deviceHeight: 836,
        pageScaleFactor: 1, offsetTop: 0, scrollOffsetX: 0, scrollOffsetY: 44, ...changes }
    });
  }
  return { session, commands, captureFrame, close, frame, shotStarted,
    currentTime: () => now, completeScreenshot: () => complete() };
}

const layout = { geometry: { viewport: { width: 1328, height: 836 } },
  stream: { changedAt: 1000, scrollX: 0, scrollY: 44 } };

test('stream uses the newest eligible frame and acknowledges each arrival', async () => {
  const h = harness();
  h.session.cast = {};
  h.session.lastFrameAt = 1020;
  h.session.lastInput = { keyUpAt: 1080 };
  h.frame(1090);
  h.frame(1085, {}, 'out-of-order');
  h.frame(1120, {}, 'future');
  const frame = await h.captureFrame(h.session, layout);
  assert.equal(frame.frame, 'stream');
  assert.equal(frame.capturedAt, 1090);
  assert.equal(frame.captureDoneAt, 1100);
  assert.equal(frame.captureSource, 'stream');
  assert.deepEqual(h.commands.map(([method]) => method), Array(3).fill('Page.screencastFrameAck'));
});

test('stream falls back for stale, duplicate, pre-release, and wrong-viewport frames', async () => {
  for (const [time, changes, lastFrameAt, keyUpAt] of [
    [1040, {}, 1000, 1035],
    [1095, {}, 1095, 1085],
    [1090, {}, 1000, 1098],
    [1095, { scrollOffsetY: 48 }, 1000, 1085],
    [1095, { deviceHeight: 600 }, 1000, 1085]
  ]) {
    const h = harness();
    h.session.cast = {};
    h.session.lastFrameAt = lastFrameAt;
    h.session.lastInput = { keyUpAt };
    h.frame(time, changes);
    const frame = await h.captureFrame(h.session, layout);
    assert.equal(frame.captureSource, 'screenshot');
    assert.equal(frame.frame, 'screenshot');
    assert.equal(frame.captureDoneAt - frame.capturedAt, 68);
    assert.ok(h.commands.some(([method]) => method === 'Page.captureScreenshot'));
  }
});

test('an unsupported stream falls back without retrying the start command', async () => {
  const h = harness({ unsupported: true });
  assert.equal((await h.captureFrame(h.session, layout)).captureSource, 'screenshot');
  assert.equal((await h.captureFrame(h.session, layout)).captureSource, 'screenshot');
  assert.deepEqual(h.commands.map(([method]) => method), [
    'Page.startScreencast', 'Page.captureScreenshot', 'Page.captureScreenshot'
  ]);
});

test('leaving the round stops the stream before acquiring a screenshot', async () => {
  const h = harness();
  h.session.cast = {};
  await h.captureFrame(h.session, { ...layout, stream: undefined });
  assert.deepEqual(h.commands.map(([method]) => method), ['Page.stopScreencast', 'Page.captureScreenshot']);
  assert.equal(h.session.cast, null);
});

test('capture alignment uses a newer valid stream frame delivered while a screenshot is in flight', async () => {
  const h = harness({ streamDuringShot: { age: 10 } });
  const frame = await h.captureFrame(h.session, { ...layout, stream: { ...layout.stream, alignTimes: true } });
  assert.equal(frame.frame, 'late-stream');
  assert.equal(frame.captureSource, 'stream');
  assert.equal(frame.supersededScreenshot, true);
  assert.equal(frame.captureDoneAt - frame.capturedAt, 10);
  assert.equal(frame.observedAt, undefined);
});

test('a longer stream wait takes the same late frame without starting a competing screenshot', async () => {
  for (const extendedWait of [false, true]) {
    const h = harness({
      deferFirstShot: true,
      scheduledFrame: { capturedAt: 1116, receivedAt: 1124 }
    });
    h.session.lastFrameAt = 1035;
    const frame = await h.captureFrame(h.session, {
      ...layout, stream: { ...layout.stream, alignTimes: true, extendedWait }
    });
    assert.equal(frame.captureSource, 'stream');
    assert.equal(frame.capturedAt, 1116);
    assert.equal(frame.captureDoneAt, 1124);
    assert.equal(!!frame.supersededScreenshot, !extendedWait);
    assert.equal(h.commands.some(([method]) => method === 'Page.captureScreenshot'), !extendedWait);
    if (!extendedWait) h.completeScreenshot();
  }
});

test('a retained fallback uses the screenshot midpoint for motion and keeps the request time', async () => {
  const aligned = { ...layout, stream: { ...layout.stream, alignTimes: true } };
  for (const options of [{}, { streamDuringShot: { age: 10, metadata: { scrollOffsetY: 20 } } },
    { streamDuringShot: { age: 50 } }]) {
    const h = harness(options);
    const frame = await h.captureFrame(h.session, aligned);
    assert.equal(frame.captureSource, 'screenshot');
    assert.equal(frame.observedAt - frame.capturedAt, 34);
    assert.equal(frame.captureDoneAt - frame.capturedAt, 68);
  }
});

test('a stream can win before the screenshot reply, with no overlapping screenshot requests', async () => {
  const h = harness({ deferFirstShot: true });
  const aligned = { ...layout, stream: { ...layout.stream, alignTimes: true } };
  const waiting = h.captureFrame(h.session, aligned);
  await h.shotStarted;
  h.frame(h.currentTime(), {}, 'wins-while-pending');
  const frame = await waiting;
  assert.equal(frame.frame, 'wins-while-pending');
  assert.ok(h.session.pendingScreenshot);

  const confirming = h.captureFrame(h.session, {
    ...aligned, stream: { ...aligned.stream, sceneCheck: 'unknown' }
  });
  await new Promise(resolve => setImmediate(resolve));
  const shots = () => h.commands.filter(([method]) => method === 'Page.captureScreenshot').length;
  assert.equal(shots(), 1);
  h.completeScreenshot();
  const screenshot = await confirming;
  assert.equal(screenshot.captureSource, 'screenshot');
  assert.equal(screenshot.sceneCheck, 'unknown');
  assert.equal(shots(), 2);
});

test('scene verification bypasses a fresh stream immediately', async () => {
  for (const sceneCheck of ['game-over', 'unknown', 'head-lost']) {
    const h = harness();
    h.session.cast = {};
    h.frame(1095);
    h.commands.length = 0;
    const frame = await h.captureFrame(h.session, { ...layout,
      stream: { ...layout.stream, sceneCheck, alignTimes: true, extendedWait: true } });
    assert.deepEqual(h.commands.map(([method]) => method), ['Page.stopScreencast', 'Page.captureScreenshot']);
    assert.equal(frame.capturedAt, 1100);
    assert.equal(frame.captureSource, 'screenshot');
    assert.equal(frame.sceneCheck, sceneCheck);
  }
});

test('session close waits for the held key to release, stops capture, then detaches', async () => {
  const h = harness();
  h.session.cast = {};
  h.session.input = Promise.resolve().then(() => { h.commands.push(['release']); });
  await h.close(h.session, '사용자 정지');
  assert.deepEqual(h.commands.map(([method]) => method), [
    'release', 'Page.stopScreencast', 'detach', 'STORK_STOPPED'
  ]);
});
