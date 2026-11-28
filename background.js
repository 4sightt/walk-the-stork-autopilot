'use strict';

// The debugger is attached only to a visible, explicitly started game tab.
const sessions = new Map();
const keys = {
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32 }
};

function allowed(url) {
  try {
    const u = new URL(url);
    return u.origin === 'https://waflash.org' && /^\/2825\/?$/.test(u.pathname);
  } catch {
    return false;
  }
}

function delay(s, ms) {
  const signal = s.abort.signal;
  if (signal.aborted || ms <= 0) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });

    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
  });
}

function send(s, method, params) {
  return chrome.debugger.sendCommand(s.target, method, params);
}

function message(s, type, details = {}) {
  return chrome.tabs.sendMessage(s.target.tabId, { type, id: s.id, ...details }, { frameId: 0 });
}

async function press(s, label, ms) {
  const key = keys[label];
  const keyDownAt = Date.now();
  let keyDownAckAt;
  let keyUpSentAt;
  try {
    await send(s, 'Input.dispatchKeyEvent', { ...key, type: 'rawKeyDown' });
    keyDownAckAt = Date.now();
    await delay(s, ms);
  } finally {
    keyUpSentAt = Date.now();
    await send(s, 'Input.dispatchKeyEvent', { ...key, type: 'keyUp' });
  }
  const keyUpAt = Date.now();
  const actualMs = keyUpAt - keyDownAt;
  const action = label === 'ArrowLeft' ? -1 : label === 'ArrowRight' ? 1 : 0;
  // Send and acknowledgement times bound delivery. The game tab can also
  // report the matching trusted DOM events inside these intervals.
  return action ? {
    id: ++s.pulseId, action, keyDownAt, keyDownAckAt, keyUpSentAt, keyUpAt, actualMs,
    label, ms: actualMs
  } : { label, ms: actualMs };
}

async function click(s, { x, y }, label) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) {
    throw new Error('게임 클릭 좌표 오류');
  }
  const button = { x, y, button: 'left', clickCount: 1 };
  const start = Date.now();
  try {
    await send(s, 'Input.dispatchMouseEvent', { ...button, type: 'mousePressed', buttons: 1 });
    await delay(s, 32);
  } finally {
    await send(s, 'Input.dispatchMouseEvent', { ...button, type: 'mouseReleased', buttons: 0 });
  }
  return { label, ms: Date.now() - start };
}

async function execute(s, reply, decisionT) {
  if (reply?.command) {
    const command = reply.command;
    const authorization = await message(s, 'STORK_AUTHORIZE', { command });
    if (s.abort.signal.aborted) return null;
    if (!authorization) throw new Error('입력 전 게임 위치 또는 포커스가 바뀜');
    if (command === 'space' && authorization.focused) return press(s, 'Space', 66);
    if (command === 'player' || command === 'retry') {
      return click(s, authorization, command === 'player' ? 'WAFlash 재생' : 'TRY AGAIN');
    }
    throw new Error('알 수 없는 게임 입력');
  }
  if (reply?.action === -1 || reply?.action === 1) {
    const holdMs = Math.min(82, Math.max(15, Number(reply.holdMs) || 25));
    const input = await press(s, reply.action === -1 ? 'ArrowLeft' : 'ArrowRight', holdMs);
    return { ...input, decisionT };
  }
  return null;
}

function close(s, reason) {
  if (s.closing) return s.closing;
  s.abort.abort();
  s.closing = (async () => {
    await s.setup?.catch(() => {});
    // Each in-flight press or click attempts its matching release before detach.
    const input = await s.input?.catch(() => null) || s.lastInput;
    if (s.attached) {
      s.attached = false;
      await chrome.debugger.detach(s.target).catch(() => {});
    }
    sessions.delete(s.target.tabId);
    await message(s, 'STORK_STOPPED', { reason, input }).catch(() => {});
  })();
  return s.closing;
}

async function loop(s) {
  try {
    while (!s.abort.signal.aborted) {
      const layout = await message(s, 'STORK_LAYOUT');
      if (s.abort.signal.aborted) break;
      if (layout?.stop) {
        await close(s, layout.reason);
        return;
      }
      const capturedAt = Date.now();
      let frame;
      let captureDoneAt;
      if (layout?.geometry && !layout.player) {
        const capture = await send(s, 'Page.captureScreenshot', {
          format: 'jpeg', quality: 85, fromSurface: true, captureBeyondViewport: false
        });
        captureDoneAt = Date.now();
        frame = capture.data;
      }
      if (s.abort.signal.aborted) break;
      const reply = await message(s, 'STORK_FRAME', {
        frame, capturedAt, captureDoneAt, geometry: layout?.geometry, input: s.lastInput
      });
      if (s.abort.signal.aborted) break;
      if (reply?.stop) {
        await close(s, reply.reason);
        return;
      }
      s.input = execute(s, reply, capturedAt);
      s.lastInput = await s.input;
      s.input = null;
      const elapsed = Date.now() - capturedAt;
      await delay(s, Math.max(s.lastInput ? 0 : 12, 45 - elapsed));
    }
  } catch (error) {
    await close(s, '캡처 또는 입력 실패 · ' + (error.message || error));
  }
}

async function start(tabId, id) {
  if (sessions.has(tabId)) return { ok: false, message: '이전 자동 주행이 종료되는 중' };
  const s = { id, target: { tabId }, abort: new AbortController(), attached: false, pulseId: 0 };
  sessions.set(tabId, s);
  s.setup = (async () => {
    const tab = await chrome.tabs.get(tabId);
    if (!tab.active || !allowed(tab.url)) throw new Error('표시된 와플래시 황새 게임 탭에서만 실행 가능');
    s.windowId = tab.windowId;
    if (s.abort.signal.aborted) return;
    await chrome.debugger.attach(s.target, '1.3');
    s.attached = true;
  })();
  try {
    await s.setup;
    if (!s.abort.signal.aborted) void loop(s);
    return { ok: true };
  } catch (error) {
    await close(s, '시작 실패 · ' + error.message);
    return { ok: false, message: error.message };
  }
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  const tabId = sender.tab?.id;
  if (tabId == null || sender.frameId !== 0 || !allowed(sender.url) || typeof request?.id !== 'string') return;
  if (request.type === 'STORK_START') {
    start(tabId, request.id).then(sendResponse);
    return true;
  }
  if (request.type === 'STORK_STOP') {
    const s = sessions.get(tabId);
    const stopped = s?.id === request.id ? close(s, request.reason || '사용자 정지') : Promise.resolve();
    stopped.then(() => sendResponse({ ok: true }));
    return true;
  }
});

chrome.debugger.onDetach.addListener(({ tabId }, reason) => {
  const s = sessions.get(tabId);
  if (!s || !s.attached) return;
  s.attached = false;
  void close(s, '디버거 연결 종료 · ' + reason);
});

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
  for (const s of sessions.values()) {
    if (s.windowId === windowId && s.target.tabId !== tabId) void close(s, '게임 탭 비활성화');
  }
});
chrome.tabs.onRemoved.addListener(tabId => {
  const s = sessions.get(tabId);
  if (s) void close(s, '게임 탭 닫힘');
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  const s = sessions.get(tabId);
  if (s && (change.status === 'loading' || (change.url && !allowed(change.url)))) {
    void close(s, '게임 탭 이동');
  }
});
