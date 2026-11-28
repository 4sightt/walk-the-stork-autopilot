'use strict';

importScripts('run-log.js', 'focus-trace.js');

// The debugger is attached only to a visible, explicitly started game tab.
const sessions = new Map();
let focusTrace;
function collectFocus(s, type, details = {}, at) {
  if (!s?.persistRuns || s.round?.endType !== 'in_progress') return;
  const counts = s.focusSummary;
  if (!counts) return;
  if (type === 'window.blur') counts.focusBlurs++;
  else if (type === 'window.focus') counts.focusGains++;
  else if (type === 'document.visibilitychange') {
    if (details.visibility !== 'hidden') return;
    counts.visibilityHidden++;
  } else if (type === 'tabs.onActivated') counts.tabSwitches++;
  else if (type === 'windows.onFocusChanged') counts.windowSwitches++;
  else if (type === 'debugger.onDetach') counts.debuggerLost++;
  else return;
  const event = { at: Number.isFinite(at) ? at : Date.now(), type };
  if (typeof details.hasFocus === 'boolean') event.hasFocus = details.hasFocus;
  if (typeof details.visibility === 'string') event.visibility = details.visibility;
  if (typeof details.gameTab === 'boolean') event.gameTab = details.gameTab;
  if (typeof details.gameWindow === 'boolean') event.gameWindow = details.gameWindow;
  counts.events.push(event);
  if (counts.events.length > 8) counts.events.shift();
}
function withFocusSummary(s, metrics) {
  const focus = s.focusSummary;
  if (!focus) return metrics;
  return {
    ...(metrics || {}), focusBlurs: focus.focusBlurs, focusGains: focus.focusGains,
    visibilityHidden: focus.visibilityHidden, tabSwitches: focus.tabSwitches,
    windowSwitches: focus.windowSwitches, debuggerLost: focus.debuggerLost,
    focusEvents: focus.events.slice()
  };
}
function recordFocus(s, type, details, at) {
  collectFocus(s, type, details, at);
  if (s.focusDiagnostics) focusTrace?.record(s.id, type, details, at);
}
const runLog = __storkAutopilotRunLog;
const runStore = () => runLog.createStore(chrome.storage.local);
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
    throw new Error('Invalid game click coordinates');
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
    if (!authorization) throw new Error('Game position or keyboard focus changed before input');
    if (command === 'space' && authorization.focused) return press(s, 'Space', 66);
    if (command === 'player' || command === 'retry') {
      return click(s, authorization, command === 'player' ? 'WAFlash Play' : 'TRY AGAIN');
    }
    throw new Error('Unknown game input');
  }
  if (reply?.action === -1 || reply?.action === 1) {
    const holdMs = Math.min(82, Math.max(15, Number(reply.holdMs) || 25));
    const input = await press(s, reply.action === -1 ? 'ArrowLeft' : 'ArrowRight', holdMs, reply.timedPulse === true);
    return { ...input, decisionT, requestedMs: holdMs };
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
  // Give the stream its normal wait before starting the speculative screenshot.
  const waitMs = layout.stream.alignTimes && !layout.stream.extendedWait ? alignedStreamWaitMs : streamWaitMs;
  const until = Date.now() + waitMs;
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

async function writeRound(s, record) {
  s.round = record;
  s.roundSaved = false;
  if (s.persistRuns === false) {
    // Session state is still required for retries and safe stopping;
    // disabling automatic records never disables the controller.
    s.roundSaved = true;
    return;
  }
  try {
    s.round = await runStore().put(record);
  } catch (error) {
    if (!record.evidence) throw error;
    const { evidence, ...withoutPreview } = record;
    s.round = await runStore().put({ ...withoutPreview, scoreScreen: 'unavailable' });
  }
  s.roundSaved = true;
}

async function recordRound(s, event) {
  if (event.type === 'start') {
    s.focusSummary = {
      focusBlurs: 0, focusGains: 0, visibilityHidden: 0,
      tabSwitches: 0, windowSwitches: 0, debuggerLost: 0, events: []
    };
    recordFocus(s, 'round.started', { mode: event.mode }, event.at);
    await writeRound(s, {
      runId: s.id + ':' + event.round, sessionId: s.id, round: event.round,
      extensionVersion: chrome.runtime.getManifest().version, controllerVersion: event.controllerVersion,
      mode: event.mode, startedAt: event.at, endedAt: null, endType: 'in_progress',
      distanceM: null, distanceStatus: 'not_collected', scoreScreen: 'not_collected',
      recordingConfig: { targetRounds: s.targetRounds, metric: 'elapsed_seconds' }
    });
  } else if (event.type === 'game_over' && s.round?.endType === 'in_progress') {
    await writeRound(s, {
      ...s.round, endedAt: event.at, endType: 'confirmed_game_over',
      distanceKind: 'final', distanceM: null, distanceStatus: 'not_collected',
      scoreReadStatus: 'not_collected', scoreScreen: 'not_collected',
      metrics: withFocusSummary(s, event.metrics)
    
    });
  }
}

function close(s, reason, source = 'session') {
  if (s.closing) return s.closing;
  const stoppedAt = Date.now();
  recordFocus(s, 'extension.stop', { reason, source }, stoppedAt);
  s.abort.abort();
  s.closing = (async () => {
    await s.setup?.catch(() => {});
    // Each in-flight press or click attempts its matching release before detach.
    const input = await s.input?.catch(() => null) || s.lastInput;
    await s.castCommand;
    if (s.attached) {
      await setScreencast(s, false);
      s.attached = false;
      recordFocus(s, 'debugger.detach-requested');
      await chrome.debugger.detach(s.target).then(
        () => recordFocus(s, 'debugger.detached'),
        () => recordFocus(s, 'debugger.detach-failed'));
    }
    // A last observation can finish while tab deactivation is closing the session.
    await s.frameReply?.catch(() => {});
    try {
      if (s.round?.endType === 'in_progress') {
        await writeRound(s, {
          ...s.round, endedAt: Math.max(s.round.startedAt, stoppedAt),
          endType: runLog.stopType(reason), endReason: reason, distanceKind: 'partial',
          metrics: withFocusSummary(s, s.latestMetrics ?? s.round.metrics)
        });
      } else if (s.round && !s.roundSaved) {
        await writeRound(s, s.round);
      }
    } catch (error) {
      reason += ' · Could not save run record · ' + error.message;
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
        await close(s, layout.reason, 'layout-reply');
        return;
      }
      const capture = await captureFrame(s, layout);
      if (s.abort.signal.aborted) break;
      const { capturedAt } = capture;
      if (capture.frame) s.lastFrameAt = capture.observedAt ?? capturedAt;
      s.frameReply = message(s, 'STORK_FRAME', {
        ...capture, geometry: layout?.geometry, input: s.lastInput
      }).then(async reply => {
        if (reply?.roundEvent) {
          try {
            await recordRound(s, reply.roundEvent);
          } catch (error) {
            return { stop: true, reason: 'Could not save run record · ' + error.message };
          }
        }
        return reply;
      });
      const reply = await s.frameReply;
      s.frameReply = null;
      if (s.abort.signal.aborted) break;
      if (reply?.stop) {
        await close(s, reply.reason, 'frame-reply');
        return;
      }
      s.input = execute(s, reply, capturedAt);
      s.lastInput = await s.input;
      s.input = null;
      const elapsed = Date.now() - capturedAt;
      await delay(s, Math.max(s.lastInput ? 0 : 12, 45 - elapsed));
    }
  } catch (error) {
    await close(s, 'Capture or input failed · ' + (error.message || error));
  }
}

async function start(tabId, id, focusDiagnostics, recordingOptions) {
  if (sessions.has(tabId)) return { ok: false, message: 'Previous autopilot session is still stopping' };
  const s = {
    id, target: { tabId }, abort: new AbortController(), attached: false, pulseId: 0,
    persistRuns: recordingOptions?.save !== false,
    saveImages: recordingOptions?.saveImages === true,
    targetRounds: Number.isInteger(recordingOptions?.targetRounds) &&
      recordingOptions.targetRounds >= 1 && recordingOptions.targetRounds <= 100
      ? recordingOptions.targetRounds : 10
  };
  if (focusDiagnostics) {
    focusTrace ??= globalThis.__storkAutopilotFocusTrace.create(chrome.storage.local);
    s.focusDiagnostics = true;
    focusTrace.start(id, tabId, focusDiagnostics);
  }
  sessions.set(tabId, s);
  s.setup = (async () => {
    const tab = await chrome.tabs.get(tabId);
    if (!tab.active || !allowed(tab.url)) throw new Error('Open the visible WAFlash Stork game tab to start');
    s.windowId = tab.windowId;
    if (s.abort.signal.aborted) return;
    await chrome.debugger.attach(s.target, '1.3');
    s.attached = true;
    recordFocus(s, 'debugger.attached', { windowId: s.windowId });
  })();
  try {
    await s.setup;
    if (!s.abort.signal.aborted) void loop(s);
    return { ok: true };
  } catch (error) {
    await close(s, 'Start failed · ' + error.message);
    return { ok: false, message: error.message };
  }
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  const tabId = sender.tab?.id;
  if (tabId == null || sender.frameId !== 0 || !allowed(sender.url)) return;
  if (request?.type === 'STORK_RUNS_LIST' || request?.type === 'STORK_RUNS_DISTANCE') {
    const result = request.type === 'STORK_RUNS_LIST'
      ? runStore().list(new Set([...sessions.values()].map(s => s.round?.runId)))
      : runStore().setDistance(request.runId, request.distance);
    result.then(records => sendResponse({ ok: true, records }),
      error => sendResponse({ ok: false, message: error.message }));
    return true;
  }
  if (request?.type === 'STORK_RUNS_CLEAR') {
    if (sessions.size) {
      sendResponse({ ok: false, message: 'Stop the run before clearing saved records.' });
      return;
    }
    runStore().clearArchived(request.snapshot, new Set()).then(
      result => sendResponse({ ok: true, ...result }),
      error => sendResponse({ ok: false, message: error.message }));
    return true;
  }
  if (typeof request?.id !== 'string') return;
  if (request.type === 'STORK_FOCUS_EVENT') {
    const s = sessions.get(tabId);
    if (s?.id === request.id) {
      collectFocus(s, request.event?.type, request.event, request.event?.at);
    }
    focusTrace?.page(request.id, tabId, request.event);
    sendResponse({ ok: true });
    return;
  }
  if (request.type === 'STORK_FOCUS_TRACE') {
    focusTrace ??= globalThis.__storkAutopilotFocusTrace.create(chrome.storage.local);
    focusTrace.read(request.id, tabId).then(trace => sendResponse({ ok: true, trace }),
      error => sendResponse({ ok: false, message: error.message }));
    return true;
  }
  if (request.type === 'STORK_START') {
    start(tabId, request.id, request.focusDiagnostics, request.recordingOptions).then(sendResponse);
    return true;
  }
  if (request.type === 'STORK_STOP') {
    const s = sessions.get(tabId);
    const source = request.focusSource === 'document.visibilitychange' ? request.focusSource : 'stop-request';
    if (s?.id === request.id && request.metrics && typeof request.metrics === 'object') {
      s.latestMetrics = request.metrics;
    }
    const stopped = s?.id === request.id ? close(s, request.reason || 'User stopped', source) : Promise.resolve();
    stopped.then(() => sendResponse({ ok: true }));
    return true;
  }
});

chrome.debugger.onDetach.addListener(({ tabId }, reason) => {
  const s = sessions.get(tabId);
  if (s) recordFocus(s, 'debugger.onDetach', { reason });
  if (!s || !s.attached) return;
  s.attached = false;
  void close(s, 'Debugger disconnected · ' + reason, 'debugger.onDetach');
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
    recordFocus(s, 'tabs.onActivated', { tabId, windowId, gameTab: s.target.tabId === tabId });
    if (s.windowId === windowId && s.target.tabId !== tabId) void close(s, 'Game tab inactive', 'tabs.onActivated');
  }
});
chrome.windows?.onFocusChanged?.addListener(windowId => {
  for (const s of sessions.values()) {
    recordFocus(s, 'windows.onFocusChanged', { windowId, gameWindow: s.windowId === windowId });
  }
});
chrome.tabs.onRemoved.addListener(tabId => {
  const s = sessions.get(tabId);
  if (s) void close(s, 'Game tab closed', 'tabs.onRemoved');
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  const s = sessions.get(tabId);
  if (s && (change.status === 'loading' || (change.url && !allowed(change.url)))) {
    void close(s, 'Game tab navigated', 'tabs.onUpdated');
  }
});
