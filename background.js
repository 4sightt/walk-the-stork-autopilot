'use strict';

// The debugger is attached only to a visible, explicitly started game tab.
const sessions = new Map();
const streamMinIntervalMs = 65;
const streamMaxAgeMs = 45;
const streamWaitMs = 35;
const alignedStreamWaitMs = 12;
const shortPulseTimerMarginMs = 8;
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

async function press(s, label, ms, timedPulse = false) {
  const key = keys[label];
  const releaseDeadline = timedPulse ? performance.now() + ms : null;
  const keyDownAt = Date.now();
  let keyDownAckAt;
  let keyUpSentAt;
  try {
    await send(s, 'Input.dispatchKeyEvent', { ...key, type: 'rawKeyDown' });
    keyDownAckAt = Date.now();
    if (releaseDeadline === null) await delay(s, ms);
    else {
      // Wake early once and use a second timer only for the remaining part of the pulse.
      await delay(s, Math.floor(releaseDeadline - performance.now() - shortPulseTimerMarginMs));
      await delay(s, Math.floor(releaseDeadline - performance.now()));
    }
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
    const input = await press(s, reply.action === -1 ? 'ArrowLeft' : 'ArrowRight', holdMs, reply.timedPulse === true);
    return { ...input, decisionT };
  }
  return null;
}

async function setScreencast(s, wanted) {
  if (wanted && !s.cast && !s.castUnavailable) {
    s.cast = {};
    s.castCommand = send(s, 'Page.startScreencast', {
      format: 'jpeg', quality: 83, maxWidth: 1100, everyNthFrame: 1
    }).catch(() => {
      s.cast = null;
      s.castUnavailable = true;
    });
    await s.castCommand;
  } else if (!wanted && s.cast) {
    s.cast = null;
    s.castCommand = send(s, 'Page.stopScreencast').catch(() => {});
    await s.castCommand;
  }
}

function matchesViewport(metadata, layout) {
  const { width, height } = layout.geometry.viewport;
  return Math.abs(metadata.deviceWidth / metadata.deviceHeight / (width / height) - 1) <= 0.015 &&
    Math.abs(metadata.pageScaleFactor - 1) <= 0.01 && Math.abs(metadata.offsetTop) <= 1 &&
    Math.abs(metadata.scrollOffsetX - layout.stream.scrollX) <= 1 &&
    Math.abs(metadata.scrollOffsetY - layout.stream.scrollY) <= 1;
}

function earliestStreamFrameAt(s, layout) {
  return Math.max((s.lastFrameAt ?? 0) + streamMinIntervalMs,
    s.lastInput?.keyUpAt ?? 0, layout.stream.changedAt + 1);
}

function latestUsableStreamFrame(s, layout, earliest, now) {
  const frame = s.cast?.latest;
  if (!frame || frame.capturedAt < earliest || now - frame.capturedAt > streamMaxAgeMs ||
      !matchesViewport(frame.metadata, layout)) return null;
  return { frame: frame.data, capturedAt: frame.capturedAt,
    captureDoneAt: frame.receivedAt, captureSource: 'stream' };
}

async function waitForStreamFrame(s, layout) {
  // Preserve the controller's minimum velocity interval and observe a
  // completed pulse before making another decision.
  const earliest = earliestStreamFrameAt(s, layout);
  await delay(s, earliest - Date.now());
  const until = Date.now() + (layout.stream.alignTimes ? alignedStreamWaitMs : streamWaitMs);
  while (!s.abort.signal.aborted) {
    const now = Date.now();
    const frame = s.cast?.latest;
    if (!s.cast || (frame && !matchesViewport(frame.metadata, layout))) return null;
    const usable = latestUsableStreamFrame(s, layout, earliest, now);
    if (usable) return usable;
    if (now >= until) break;
    await delay(s, Math.min(8, until - now));
  }
  return null;
}

async function screenshot(s) {
  const capturedAt = Date.now();
  const image = await send(s, 'Page.captureScreenshot', {
    format: 'jpeg', quality: 85, fromSurface: true, captureBeyondViewport: false
  });
  return { frame: image.data, capturedAt, captureDoneAt: Date.now(), captureSource: 'screenshot' };
}

function alignScreenshot(frame) {
  // CDP provides a bounded request/reply interval for screenshots.
  // Keep the request time in the log and use the midpoint for velocity.
  return { ...frame, observedAt: Math.round((frame.capturedAt + frame.captureDoneAt) / 2) };
}

async function raceFallback(s, layout) {
  const earliest = earliestStreamFrameAt(s, layout);
  const pending = screenshot(s).then(frame => ({ frame }), error => ({ error }));
  s.pendingScreenshot = pending;
  void pending.then(() => {
    if (s.pendingScreenshot === pending) s.pendingScreenshot = null;
  });

  while (!s.abort.signal.aborted) {
    const fresh = latestUsableStreamFrame(s, layout, earliest, Date.now());
    if (fresh) return { ...fresh, supersededScreenshot: true };
    const settled = await Promise.race([pending, delay(s, 8)]);
    if (!settled) continue;
    if (settled.error) throw settled.error;

    const frame = alignScreenshot(settled.frame);
    const newer = latestUsableStreamFrame(s, layout, Math.max(earliest, frame.observedAt + 1), Date.now());
    return newer ? { ...newer, supersededScreenshot: true } : frame;
  }
  return { capturedAt: Date.now() };
}

async function captureFrame(s, layout) {
  const visible = !!layout?.geometry && !layout.player;
  const sceneCheck = layout?.stream?.sceneCheck;
  // Scene verification must see a full screenshot even if a fresh stream frame arrives.
  await setScreencast(s, visible && !!layout.stream && !sceneCheck);
  if (s.cast) {
    const fresh = await waitForStreamFrame(s, layout);
    if (fresh) return fresh;
  }
  if (!visible || s.abort.signal.aborted) return { capturedAt: Date.now() };

  // A previous stream decision may have left one passive snapshot in
  // flight. Drain it before requesting another snapshot of this tab.
  if (s.pendingScreenshot) {
    await s.pendingScreenshot;
    if (s.abort.signal.aborted) return { capturedAt: Date.now() };
    if (s.cast) {
      const fresh = latestUsableStreamFrame(s, layout, earliestStreamFrameAt(s, layout), Date.now());
      if (fresh) return fresh;
    }
  }
  if (layout.stream?.alignTimes && s.cast) return raceFallback(s, layout);
  let frame = await screenshot(s);
  if (layout.stream?.alignTimes) frame = alignScreenshot(frame);
  return sceneCheck ? { ...frame, sceneCheck } : frame;
}

function close(s, reason) {
  if (s.closing) return s.closing;
  s.abort.abort();
  s.closing = (async () => {
    await s.setup?.catch(() => {});
    // Each in-flight press or click attempts its matching release before detach.
    const input = await s.input?.catch(() => null) || s.lastInput;
    await s.castCommand;
    if (s.attached) {
      await setScreencast(s, false);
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
      const capture = await captureFrame(s, layout);
      if (s.abort.signal.aborted) break;
      const { capturedAt } = capture;
      if (capture.frame) s.lastFrameAt = capture.observedAt ?? capturedAt;
      const reply = await message(s, 'STORK_FRAME', {
        ...capture, geometry: layout?.geometry, input: s.lastInput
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

chrome.debugger.onEvent.addListener(({ tabId }, method, params) => {
  const s = sessions.get(tabId);
  if (method !== 'Page.screencastFrame' || !s?.cast || s.abort.signal.aborted) return;
  const { data, metadata, sessionId } = params;
  const receivedAt = Date.now();
  void send(s, 'Page.screencastFrameAck', { sessionId }).catch(() => {});
  const capturedAt = Math.round(metadata?.timestamp * 1000);
  if (!data || !Number.isFinite(capturedAt) || capturedAt > receivedAt ||
      capturedAt <= (s.cast.latest?.capturedAt ?? 0)) return;
  s.cast.latest = { data, metadata, receivedAt, capturedAt };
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
