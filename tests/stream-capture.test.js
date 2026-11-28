'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function harness({ unsupported = false } = {}) {
  let now = 1100;
  const commands = [];
  const listeners = {};
  const on = name => ({ addListener(fn) { listeners[name] = fn; } });
  const context = {
    Date: { now: () => now },
    setTimeout(fn, ms) {
      queueMicrotask(() => { now += ms; fn(); });
      return 1;
    },
    clearTimeout() {},
    chrome: {
      runtime: { onMessage: on('message') },
      debugger: {
        onDetach: on('detach'),
        onEvent: on('event'),
        async sendCommand(_, method, params) {
          commands.push([method, params]);
          if (method === 'Page.startScreencast' && unsupported) throw new Error('unsupported');
          if (method === 'Page.captureScreenshot') {
            now += 68;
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
  return {
    session, commands, captureFrame, close,
    frame(time, changes = {}, data = 'stream') {
      listeners.event({ tabId: 1 }, 'Page.screencastFrame', {
        data, sessionId: 3,
        metadata: { timestamp: time / 1000, deviceWidth: 1328, deviceHeight: 836,
          pageScaleFactor: 1, offsetTop: 0, scrollOffsetX: 0, scrollOffsetY: 44, ...changes }
      });
    }
  };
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

test('session close waits for the held key to release, stops capture, then detaches', async () => {
  const h = harness();
  h.session.cast = {};
  h.session.input = Promise.resolve().then(() => { h.commands.push(['release']); });
  await h.close(h.session, '사용자 정지');
  assert.deepEqual(h.commands.map(([method]) => method), [
    'release', 'Page.stopScreencast', 'detach', 'STORK_STOPPED'
  ]);
});
