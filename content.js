// Observes the game and authorizes an input only for the screen that needs it.
(() => {
  'use strict';

  if (location.origin !== 'https://waflash.org' || !/^\/2825\/?$/.test(location.pathname)) return;
  const vision = globalThis.__storkAutopilotVision;
  const policy = globalThis.__storkAutopilotCore;
  const poseVision = globalThis.__storkAutopilotPose;
  const diagnostics = globalThis.__storkAutopilotDiagnostics;
  const runLog = globalThis.__storkAutopilotRunLog;
  const frameEvidence = globalThis.__storkAutopilotFrameEvidence;
  const roundMetrics = globalThis.__storkAutopilotRunMetrics;
  const canvas = document.createElement('canvas');
  canvas.width = vision.width;
  canvas.height = vision.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const tracker = vision.createTracker();
  const defaultControlMode = 'crossing-head-recheck';
  const root = document.createElement('div');
  root.id = 'stork-autopilot-panel';
  root.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:2147483646';
  const panel = root.attachShadow({ mode: 'closed' });
  panel.innerHTML = [
    '<style>',
    '*{box-sizing:border-box}',
    'section{width:270px;max-width:calc(100vw - 24px);background:#16202e;color:#f1f5fa;',
    'border:1px solid #57657b;border-radius:12px;box-shadow:0 8px 24px #0007;padding:10px;',
    'font:12px/1.45 system-ui,sans-serif}',
    'h3{font-size:14px;margin:0 0 5px}p{margin:5px 0;overflow-wrap:anywhere}',
    '.row{display:flex;gap:6px;margin:7px 0}',
    'button{flex:1.25;white-space:nowrap;cursor:pointer;border:1px solid #6b819a;background:#2d4966;color:white;',
    'font:inherit;padding:6px 4px;border-radius:6px}',
    'button:disabled{opacity:.42;cursor:default}',
    '#continuous{background:#245e50}#stop{flex:.6;background:#6b3543}',
    'details{color:#c3d3e5}pre{white-space:pre-wrap;margin:5px 0}',
    'select{flex:1;min-width:0;background:#293a4f;color:#f1f5fa;border:1px solid #6b819a;border-radius:5px;padding:5px}',
    '#distanceM{width:100%;min-width:0;font:inherit;padding:5px;border-radius:5px;border:1px solid #6b819a}',
    '#scoreImage{width:100%;height:auto;background:white;border-radius:4px}',
    '</style>',
    '<section><h3>Stork Autopilot</h3>',
    '<p id="status" role="status">Ready</p>',
    '<p id="count"></p>',
    '<p id="modeStatus">Stream Wait + Head Recheck</p>',
    '<div class="row"><label><input id="autoSave" type="checkbox" checked> Auto-save Results</label></div>',
    '<div class="row"><label for="maxRounds">Rounds to Run</label>',
    '<input id="maxRounds" type="number" min="1" max="100" step="1" value="10" style="width:68px"></div>',
    '<div class="row"><button id="single">Single Run</button>',
    '<button id="continuous">Continuous Run</button><button id="stop">Stop</button></div>',
    '<p id="saveStatus"></p><p id="storedSummary"></p>',
    '<div class="row"><button id="exportRuns">Export All Records</button></div>',
    '<p id="logStatus" role="status"></p>',
    // Compatibility-only controls stay hidden; they cannot be activated from
    // the simplified user interface, preserving legacy diagnostics/test wiring.
    '<div id="legacyControls" hidden>',
    '<input id="saveImages" type="checkbox">',
    '<details id="runLog"><summary>Previous Results</summary>',
    '<p id="bestDistance"></p><select id="loggedRun"></select><p id="runResult"></p>',
    '<img id="scoreImage" alt="" hidden>',
    '<form id="distanceForm" hidden><label id="distanceLabel" for="distanceM"></label>',
    '<input id="distanceM"><button id="saveDistance" type="submit">Save</button></form></details>',
    '<details id="details"><summary>Internal Diagnostics</summary>',
    '<select id="controlMode">',
    '<option value="' + defaultControlMode + '" selected>Stream Wait + Head Recheck</option>',
    '<option value="crossing-stream-wait">Stream Wait</option>',
    '<option value="head">Head Position</option>',
    '<option value="pose">Body Lean</option>',
    '<option value="distance">Early Braking</option>',
    '<option value="damped">Center Damping</option>',
    '<option value="fast">Live Observation</option>',
    '<option value="synced">Capture Alignment</option>',
    '<option value="recover">Tracking Recovery</option>',
    '<option value="timed">Pulse Timing</option>',
    '<option value="crossing">Crossing Brake</option>',
    '<option value="crossing-deadline">Long Pulse Timing</option></select>',
    '<button id="exportTrace">Detailed CSV</button>',
    '<label><input id="armEvidence" type="checkbox">Frame Capture</label>',
    '<label><input id="armHeadDiagnostics" type="checkbox">Detection Details</label>',
    '<label><input id="armFocusTrace" type="checkbox">Focus Details</label>',
    '<button id="exportEvidence">Frame ZIP</button>',
    '<button id="exportFocusTrace">Focus JSON</button>',
    '<p id="focusStatus"></p><p id="evidenceStatus"></p><pre id="diagnostic"></pre>',
    '</details></div></section>'
  ].join('\n');
  document.documentElement.appendChild(root);
  const $ = id => panel.getElementById(id);
  const labels = {
    player: 'WAFlash Play Button', title: 'Game Title', ready: 'Ready to Start',
    walking: 'Walking', over: 'Game Over', unknown: 'Waiting for Screen'
  };
  const modeLabels = {
    head: 'Head Position', pose: 'Body Lean (experimental)',
    distance: 'Long-distance Early Braking (experimental)', damped: 'Long-distance Center Damping (experimental)',
    fast: 'Long-distance Live Observation (experimental)', synced: 'Long-distance Capture Alignment (experimental)',
    recover: 'Long-distance Tracking Recovery (experimental)', timed: 'Long-distance Pulse Timing (experimental)',
    crossing: 'Long-distance Crossing Brake (experimental)', 'crossing-deadline': 'Crossing Brake + Long Pulse Timing (experimental)',
    'crossing-stream-wait': 'Stream Wait',
    'crossing-head-recheck': 'Stream Wait + Head Recheck'
  };
  const extendedStreamWait = mode => mode === 'crossing-stream-wait' || mode === 'crossing-head-recheck';
  const usesLongPulseDeadlines = mode => mode === 'crossing-deadline' || extendedStreamWait(mode);
  const usesCrossingBrake = mode => mode === 'crossing' || usesLongPulseDeadlines(mode);
  const usesTimedPulses = mode => mode === 'timed' || usesCrossingBrake(mode);
  const usesRecovery = mode => mode === 'recover' || usesTimedPulses(mode);
  const alignsCapture = mode => mode === 'synced' || usesRecovery(mode);
  const usesStream = mode => mode === 'fast' || alignsCapture(mode);
  const headCheckDelayMs = 250;
  const createPoseController = mode => policy.create({
    earlyBrake: mode === 'distance',
    centerDamping: mode === 'damped' || usesStream(mode)
  });

  let run;
  let exportingEvidence = false;
  let recordedRuns = [];
  let pendingArchive = null;
  let logRequest = 0;
  let status = 'Ready to Start';
  let layoutChange = 0;
  const changed = () => { layoutChange = Date.now(); };
  window.addEventListener('resize', changed);
  document.addEventListener('scroll', changed, { capture: true, passive: true });
  window.visualViewport?.addEventListener('resize', changed);
  window.visualViewport?.addEventListener('scroll', changed);

  function render() {
    $('status').textContent = status;
    $('count').textContent = 'Completed rounds: ' + (run?.completed || 0);
    $('single').disabled = !!run?.active || exportingEvidence;
    $('continuous').disabled = $('single').disabled || $('armEvidence').checked || $('armHeadDiagnostics').checked ||
      $('armFocusTrace').checked;
    $('stop').disabled = !run?.active || run.cancelled;
    $('controlMode').disabled = !!run?.active;
    for (const id of ['autoSave', 'maxRounds']) $(id).disabled = !!run?.active;
    $('saveImages').disabled = !!run?.active || $('autoSave').checked === false;
    $('saveStatus').textContent = run?.active
      ? (run.recordingOptions.save ? 'Recording' : 'Running without saving') +
        ' · ' + run.completed + '/' + run.recordingOptions.targetRounds + ' rounds'
      : ($('autoSave').checked === false ? 'Auto-save is off' : 'Auto-save is on');
    $('exportRuns').disabled = !!run?.active || !recordedRuns.length;
    $('exportRuns').textContent = pendingArchive ? 'Confirm Download & Clear' : 'Export All Records';
    $('exportTrace').disabled = !!run?.active || !(run?.trace?.length);
    $('armEvidence').disabled = !!run?.active || exportingEvidence;
    $('armHeadDiagnostics').disabled = $('armEvidence').disabled;
    $('armFocusTrace').disabled = $('armEvidence').disabled;
    $('exportFocusTrace').disabled = !!run?.active;
    $('exportEvidence').disabled = !!run?.active || exportingEvidence || !run?.evidence?.entries.length;
    if (!$('details').open || !run) return;

    const formatRect = rect => rect && [rect.left, rect.top, rect.width, rect.height].map(Math.round).join(', ');
    const bounds = formatRect(run.geometry?.rect);
    const head = run.head && [run.head.x, run.head.y].map(value => value.toFixed(3)).join(', ');
    const input = run.input;
    $('diagnostic').textContent = [
      'Screen ' + labels[run.scene] + ' · bounds ' + (bounds || '—'),
      ...(bounds ? ['Canvas ' + formatRect(run.geometry.canvasRect)] : []),
      'Head ' + (head || '—') + ' · detected ' + run.tracked,
      'Mode ' + modeLabels[run.controlMode] +
        ' · input ' + (run.activeSignal || '—'),
      'Body ' + (run.pose?.body
        ? [run.pose.body.x, run.pose.body.y].map(v=>v.toFixed(3)).join(', ')
        : 'not detected') +
        ' · angle ' + (Number.isFinite(run.pose?.angle) ? run.pose.angle.toFixed(3) : '—') +
        ' · reference ' + (Number.isFinite(run.pose?.reference) ? run.pose.reference.toFixed(3) : '—'),
      'Observed ' + (run.trace?.length || 0) + ' frames' +
        ' · forecast latency ' + (Number.isFinite(run.predictionLatencyMs)
          ? run.predictionLatencyMs + 'ms' : '—'),
      'Last input ' + (input ? input.label + ' · ' + input.ms + 'ms' : '—'),
      ...run.events
    ].join('\n');
  }

  function note(s, message) {
    s.events.unshift(message);
    s.events.length = Math.min(s.events.length, 6);
  }

  function download(csv, name) {
    downloadFile(new Blob([csv], { type: 'text/csv;charset=utf-8' }), name);
  }

  function downloadFile(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.documentElement.appendChild(a);
    try { a.click(); } finally {
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  const outcomeLabels = {
    confirmed_game_over: 'Game over confirmed', in_progress: 'Walking', interrupted: 'Interrupted before game over',
    focus_loss: 'Keyboard focus lost', tracking_failure: 'Tracking failure', scene_failure: 'Screen recognition failed',
    tab_inactive: 'Tab inactive', tab_closed_or_navigated: 'Tab closed or navigated',
    user_stop: 'User stopped', session_stop: 'Session stopped'
  };

  function showRun() {
    const record = recordedRuns.find(entry => entry.runId === $('loggedRun').value);
    const scoreImage = $('scoreImage');
    scoreImage.hidden = !record?.evidence;
    if (record?.evidence) scoreImage.src = record.evidence;
    else scoreImage.removeAttribute('src');
    $('runResult').textContent = record
      ? outcomeLabels[record.endType] + ' · ' + (record.distanceM == null ? 'Distance not verified' :
        record.distanceM + ' m' + (record.distanceStatus === 'auto_verified' ? ' (auto-read)' : ' (manually verified)'))
      : 'No saved rounds.';
    $('distanceForm').hidden = !record?.distanceKind;
    $('distanceLabel').textContent = record?.distanceKind === 'partial'
      ? 'Distance on screen before stop (m)' : 'Distance on game-over screen (m)';
    $('distanceM').value = record?.distanceM ?? '';
  }

  async function refreshRunLog(preferNewest = false) {
    const request = ++logRequest;
    try {
      const reply = await chrome.runtime.sendMessage({ type: 'STORK_RUNS_LIST' });
      if (request !== logRequest) return;
      if (!reply?.ok) throw new Error(reply?.message || 'No response');
      recordedRuns = reply.records;
      const select = $('loggedRun');
      const selected = preferNewest ? null : select.value;
      const options = [...recordedRuns].reverse().map(record => {
        const option = document.createElement('option');
        option.value = record.runId;
        option.textContent = new Date(record.startedAt).toLocaleString('en-US') +
          ' · ' + record.mode + ' · ' + record.round + ' rounds';
        return option;
      });
      select.replaceChildren(...options);
      if (recordedRuns.some(record => record.runId === selected)) select.value = selected;
      select.disabled = !recordedRuns.length;
      const valid = recordedRuns.filter(record => record.endType === 'confirmed_game_over' &&
        Number.isFinite(record.startedAt) && Number.isFinite(record.endedAt) &&
        record.endedAt >= record.startedAt);
      const bestMs = valid.length
        ? Math.max(...valid.map(record => record.endedAt - record.startedAt)) : null;
      $('storedSummary').textContent = recordedRuns.length + ' saved rounds' +
        (bestMs === null ? '' : ' · longest ' + (bestMs / 1000).toFixed(1) + 's');
      render();
      showRun();
      $('logStatus').textContent = '';
    } catch (error) {
      if (request === logRequest) $('logStatus').textContent = 'Could not load run history · ' + error.message;
    }
  }

  function focusSnapshot() {
    return { at: Date.now(), visibility: document.visibilityState, hasFocus: document.hasFocus() };
  }

  function reportFocus(type) {
    if (!run?.active || (!run.focusTraceReady && !run.recordingOptions.save)) return;
    void chrome.runtime.sendMessage({
      type: 'STORK_FOCUS_EVENT', id: run.id, event: { type, ...focusSnapshot() }
    }).catch(() => {});
  }

  function finish(s, reason, input) {
    const pulse = takePulse(s, input);
    if (s.walking || pulse.pulseId) {
      appendTrace(s, {
        run: s.completed + 1, t: Date.now(), mode: s.controlMode,
        event: 'session-stop', screen: s.scene, stopReason: reason, ...pulse
      });
    }
    reportFocus('page.stopped');
    s.active = false;
    if (s.evidenceBuffer) {
      s.evidence = s.evidenceBuffer.select();
      s.evidenceBuffer = null;
      $('evidenceStatus').textContent = s.evidence.entries.length
        ? s.evidence.entries.length + ' images ready to export from tab memory'
        : 'No game frames available for export.';
    }
    s.head = null;
    status = reason;
    note(s, reason);
    render();
    void refreshRunLog(true);
  }

  function selectedMode() {
    const value = $('controlMode').value;
    const mode = Object.hasOwn(modeLabels, value) ? value : defaultControlMode;
    $('modeStatus').textContent = 'Control policy: ' + modeLabels[mode];
    return mode;
  }

  function begin(continuous) {
    const armed = $('armEvidence');
    const headDiagnostics = $('armHeadDiagnostics');
    const focus = $('armFocusTrace');
    if (run?.active || document.hidden || exportingEvidence ||
        (continuous && (armed.checked || headDiagnostics.checked || focus.checked))) return;
    const controlMode = selectedMode();
    const requestedRounds = Number($('maxRounds').value);
    const recordingOptions = {
      save: $('autoSave').checked !== false,
      targetRounds: continuous && Number.isInteger(requestedRounds)
        ? Math.max(1, Math.min(100, requestedRounds)) : continuous ? 10 : 1
    };
    const s = {
      id: crypto.randomUUID(), active: true, cancelled: false, continuous, controlMode, recordingOptions,
      metrics: null, scene: 'unknown',
      sceneCount: 0, sceneSince: 0, completed: 0, tracked: 0, head: null, geometry: null, input: null,
      controller: policy.create(), poseController: createPoseController(controlMode),
      poseTracker: poseVision?.createPoseTracker(), pose: null, poseMissing: 0,
      lastVerifiedPose: null, missedHeads: 0,
      focusRestoredAt: 0, userMovedFocus: false,
      activeSignal: '—', trace: [], walking: false, pending: null, authorized: null,
      lastHeadAt: 0, lastKnownAt: Date.now(), events: []
    };
    if (armed.checked) {
      armed.checked = false;
      s.evidenceBuffer = frameEvidence.createBuffer();
      $('details').open = false;
    }
    if (headDiagnostics.checked) {
      headDiagnostics.checked = false;
      s.headDiagnostics = true;
      $('details').open = false;
    }
    const traceFocus = focus.checked === true;
    if (traceFocus) {
      focus.checked = false;
      $('details').open = false;
    }
    $('focusStatus').textContent = traceFocus ? 'Recording focus events for this round' : '';
    $('evidenceStatus').textContent = s.evidenceBuffer ? 'Saving game frames for this round' : '';
    run = s;
    $('runLog').open = false;
    status = 'Checking game screen';
    render();
    const stage = vision.discoverStage();
    stage?.element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    stage?.element.focus({ preventScroll: true });
    const startRequest = { type: 'STORK_START', id: s.id, recordingOptions };
    if (traceFocus) startRequest.focusDiagnostics = focusSnapshot();
    chrome.runtime.sendMessage(startRequest).then(reply => {
      if (run === s && s.active && !reply?.ok) finish(s, 'Could not start · ' + (reply?.message || 'No response'));
    }).catch(error => {
      if (run === s && s.active) finish(s, 'Could not start · ' + error.message);
    });
    s.focusTraceReady = traceFocus;
  }

  async function stop(reason, focusSource) {
    const s = run;
    if (!s?.active || s.cancelled) return;
    s.cancelled = true;
    status = 'Stopping safely';
    render();
    try {
      const request = { type: 'STORK_STOP', id: s.id, reason,
        metrics: s.metrics?.summary() };
      if (s.focusTraceReady && focusSource) request.focusSource = focusSource;
      await chrome.runtime.sendMessage(request);
      if (run === s && s.active) finish(s, reason);
    } catch (error) {
      if (run === s && s.active) finish(s, 'Stop request failed · ' + error.message);
    }
  }

  $('single').addEventListener('click', () => begin(false));
  $('continuous').addEventListener('click', () => begin(true));
  $('stop').addEventListener('click', () => { void stop('User stopped'); });
  $('controlMode').addEventListener('change', selectedMode);
  const preferenceKey = 'stork-run-preferences-v1';
  function storePreferences() {
    render();
    if (chrome.storage?.local) void chrome.storage.local.set({
      [preferenceKey]: {
        autoSave: $('autoSave').checked !== false,
        maxRounds: Math.max(1, Math.min(100, Number($('maxRounds').value) || 10))
      }
    }).catch(() => {});
  }
  for (const id of ['autoSave', 'maxRounds']) {
    $(id).addEventListener('change', storePreferences);
  }
  if (chrome.storage?.local) void chrome.storage.local.get(preferenceKey).then(values => {
    const saved = values?.[preferenceKey];
    if (!saved || run?.active) return;
    $('autoSave').checked = saved.autoSave !== false;
    $('maxRounds').value = String(Number.isInteger(saved.maxRounds) &&
      saved.maxRounds >= 1 && saved.maxRounds <= 100 ? saved.maxRounds : 10);
    render();
  }).catch(() => {});
  $('details').addEventListener('toggle', render);
  $('armEvidence').addEventListener('change', render);
  $('armHeadDiagnostics').addEventListener('change', render);
  $('armFocusTrace').addEventListener('change', render);
  $('exportFocusTrace').addEventListener('click', async () => {
    if (run?.active) return;
    try {
      const reply = await chrome.runtime.sendMessage({ type: 'STORK_FOCUS_TRACE', id: '' });
      if (!reply?.ok) throw new Error(reply?.message || 'No response');
      if (!reply.trace) {
        $('focusStatus').textContent = 'No focus history for this tab.';
        return;
      }
      const json = JSON.stringify(reply.trace, null, 2);
      downloadFile(new Blob([json], { type: 'application/json' }), 'waflash-focus-' + reply.trace.sessionId + '.json');
      $('focusStatus').textContent = 'Focus history download requested';
    } catch (error) {
      $('focusStatus').textContent = 'Focus history export failed · ' + error.message;
    }
  });
  $('exportEvidence').addEventListener('click', async () => {
    const s = run;
    if (s?.active || !s?.evidence?.entries.length || exportingEvidence) return;
    exportingEvidence = true;
    $('evidenceStatus').textContent = 'Extracting game frames';
    render();
    try {
      const blob = await frameEvidence.archive(s.evidence, diagnostics.csv);
      downloadFile(blob, 'waflash-frame-evidence-' + s.id + '.zip');
      $('evidenceStatus').textContent = 'Saved frame ZIP download requested';
    } catch (error) {
      $('evidenceStatus').textContent = 'Frame export failed · ' + error.message;
    } finally {
      exportingEvidence = false;
      render();
    }
  });
  $('exportTrace').addEventListener('click', () => {
    if (!run || run.active || !run.trace.length) return;
    download(diagnostics.csv(run.trace), 'waflash-controller-diagnostics.csv');
  });
  $('runLog').addEventListener('toggle', () => {
    if (run?.active) $('runLog').open = false;
    else if ($('runLog').open) void refreshRunLog();
  });
  $('loggedRun').addEventListener('change', showRun);
  $('exportRuns').addEventListener('click', async () => {
    if (run?.active) return;
    $('exportRuns').disabled = true;
    try {
      if (pendingArchive) {
        const confirmed = typeof window.confirm === 'function' && window.confirm(
          'Have you verified the CSV file was saved in your Downloads folder?\n' +
          'Only the ' + pendingArchive.length + ' exported rounds will be cleared from Chrome storage.');
        if (!confirmed) return;
        const reply = await chrome.runtime.sendMessage({
          type: 'STORK_RUNS_CLEAR', snapshot: pendingArchive
        });
        if (!reply?.ok) throw new Error(reply?.message || 'Could not clear records');
        pendingArchive = null;
        await refreshRunLog();
        $('logStatus').textContent = reply.cleared + ' rounds cleared; your downloaded CSV was not changed';
        return;
      }
      const reply = await chrome.runtime.sendMessage({ type: 'STORK_RUNS_LIST' });
      if (!reply?.ok) throw new Error(reply?.message || 'Could not load records');
      const records = reply.records;
      if (!records.length) {
        $('logStatus').textContent = 'No records to export.';
        return;
      }
      const snapshot = records.map(record => ({
        runId: record.runId, startedAt: record.startedAt,
        endedAt: record.endedAt ?? null, endType: record.endType,
        revision: record.revision ?? null
      }));
      const file = 'waflash-runs-' + new Date().toISOString().replace(/[:.]/g, '-') + '.csv';
      download(runLog.csv(records), file);
      pendingArchive = snapshot;
      recordedRuns = records;
      $('logStatus').textContent = records.length +
        ' rounds: download requested. Check the CSV, then click again to clear.';
    } catch (error) {
      $('logStatus').textContent = 'Record export failed · ' + error.message;
    } finally {
      render();
    }
  });
  $('distanceForm').addEventListener('submit', async event => {
    event.preventDefault();
    if (run?.active || $('saveDistance').disabled) return;
    $('saveDistance').disabled = true;
    try {
      const reply = await chrome.runtime.sendMessage({
        type: 'STORK_RUNS_DISTANCE', runId: $('loggedRun').value, distance: $('distanceM').value
      });
      if (!reply?.ok) throw new Error(reply?.message || 'No response');
      await refreshRunLog();
    } catch (error) {
      $('logStatus').textContent = 'Could not save distance · ' + error.message;
    } finally {
      $('saveDistance').disabled = false;
    }
  });
  for (const id of ['details', 'runLog']) {
    $(id).addEventListener('mousedown', event => {
      if (run?.active && event.target.tagName === 'SUMMARY') event.preventDefault();
    });
  }
  window.addEventListener('blur', () => reportFocus('window.blur'));
  window.addEventListener('focus', () => reportFocus('window.focus'));
  document.addEventListener('visibilitychange', () => {
    reportFocus('document.visibilitychange');
    if (document.hidden) void stop('Game tab inactive', 'document.visibilitychange');
  });

  function recordKey(event, phase) {
    const key = run?.expectedKey;
    if (!key || !event.isTrusted || event.repeat || event.code !== key.code ||
        event.target !== key.target) return;
    // A duplicate makes delivery ambiguous. Only the armed arrow and its
    // matching debugger interval can reach the export.
    key[phase] = key[phase] === undefined ? performance.timeOrigin + event.timeStamp : null;
  }

  document.addEventListener('pointerdown', event => {
    if (run?.active && event.isTrusted &&
        event.target !== vision.discoverStage()?.element) run.userMovedFocus = true;
  }, true);
  document.addEventListener('keydown', event => {
    if (run?.active && event.isTrusted && event.code === 'Tab') {
      run.userMovedFocus = true;
    }
    recordKey(event, 'down');
  }, true);
  document.addEventListener('focusin', event => {
    if (run?.active && event.target === vision.discoverStage()?.element) run.userMovedFocus = false;
  }, true);
  document.addEventListener('keyup', event => recordKey(event, 'up'), true);

  function takePulse(s, input) {
    const events = s.expectedKey;
    s.expectedKey = null;
    if (!input?.id || input.id === s.tracePulseId) return {};
    s.tracePulseId = input.id;
    return diagnostics.pulseFields(input, events);
  }

  function appendTrace(s, row) {
    const recorded = { ...row, runId: s.id + ':' + row.run };
    s.trace.push(recorded);
    if (s.trace.length > 2400) s.trace.shift();
    return recorded;
  }

  function recordFrame(s, message, screen, decision, previous, pulse, decisionAt) {
    const t = message.capturedAt;
    const tracking = decision.focusState === 'restored' ? 'focus-restored'
      : screen === 'unknown' ? 'scene-unknown'
      : screen !== 'walking' ? undefined
        : !s.head ? 'head-lost'
          : previous.head ? 'tracked' : s.tracked === 1 ? 'warming-up' : 'reacquired';
    const pose = screen === 'walking' ? s.pose : null;
    if (!previous.walking) s.tracePoseSeen = false;
    const poseTracking = s.controlMode === 'head' || screen !== 'walking' ? undefined
      : pose?.signal ? (s.tracePoseSeen && !previous.pose ? 'reacquired' : 'tracked')
        : pose ? 'calibrating' : s.tracePoseSeen ? 'lost' : 'unavailable';
    if (pose?.signal) s.tracePoseSeen = true;
    const frameIntervalMs = previous.walking ? t - s.traceFrameT : undefined;
    s.traceFrameT = t;

    const row = appendTrace(s, {
      run: previous.round, t, mode: s.controlMode, screen,
      event: s.completed >= previous.round ? 'game-over' : previous.walking ? 'frame' : 'run-start',
      tracking, poseTracking,
      signal: decision.controllerVersion ? s.activeSignal : undefined,
      headX: s.head?.x, headY: s.head?.y, headScore: s.head?.score,
      bodyX: pose?.body?.x, bodyY: pose?.body?.y, poseScore: pose?.score,
      angle: pose?.angle, reference: pose?.reference, pseudoX: pose?.signal?.x,
      baselineForecast: decision.baselineForecast, poseForecast: decision.poseForecast,
      captureDoneAt: message.captureDoneAt, decisionAt, frameIntervalMs,
      captureSource: message.captureSource,
      observedAt: message.observedAt, supersededScreenshot: message.supersededScreenshot,
      sceneCheck: message.sceneCheck,
      verifiedRecovery: decision.verifiedRecovery,
      headRechecked: decision.headRechecked,
      timedPulse: decision.timedPulse,
      focusState: decision.focusState,
      ...s.headTrace,
      ...pulse,
      ...(decision.controllerVersion ? diagnostics.decisionFields(decision) : {})
    });
    s.metrics?.addFrame(row);
    return row;
  }

  function layout() {
    const stage = vision.discoverStage();
    const viewport = { width: innerWidth, height: innerHeight };
    const r = stage?.rect;
    if (!r || (window.visualViewport?.scale || 1) !== 1 ||
        r.left + r.width * 0.067 < 0 || r.left + r.width * 0.89 > viewport.width ||
        r.top + r.height * 0.06 < 0 || r.top + r.height * 0.82 > viewport.height) {
      return { stage, geometry: null, player: null };
    }
    return { stage, geometry: { rect: r, canvasRect: stage.canvasRect, viewport }, player: vision.playerButton() };
  }

  function sameGeometry(first, second) {
    return first && second && first.viewport.width === second.viewport.width &&
      first.viewport.height === second.viewport.height &&
      ['left', 'top', 'width', 'height'].every(key => Math.abs(first.rect[key] - second.rect[key]) < 0.75);
  }

  async function readFrame(frame, geometry) {
    const decoded = atob(frame);
    const bytes = new Uint8Array(decoded.length);
    for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i);
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
    try {
      const { rect, viewport } = geometry;
      const sx = bitmap.width / viewport.width;
      const sy = bitmap.height / viewport.height;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(
        bitmap, rect.left * sx, rect.top * sy, rect.width * sx, rect.height * sy,
        0, 0, canvas.width, canvas.height
      );
      return ctx.getImageData(0, 0, canvas.width, canvas.height);
    } finally {
      bitmap.close();
    }
  }

  const stopWith = reason => ({ stop: true, reason });

  function command(s, name, screen, now) {
    s.pending = { name, screen, started: now };
    s.authorized = name;
    return { command: name };
  }

  function authorize(s, name) {
    if (s.authorized !== name || document.hidden || s.cancelled) return null;
    s.authorized = null;
    const { stage, geometry, player } = layout();
    if (!sameGeometry(s.geometry, geometry)) return null;

    if (name === 'player') return player;
    if (name === 'retry') {
      const { rect } = geometry;
      const x = rect.left + rect.width * vision.retryPoint.x;
      const y = rect.top + rect.height * vision.retryPoint.y;
      return vision.pointOn(stage.element, x, y) ? { x, y } : null;
    }
    if (name === 'space') {
      stage.element.focus({ preventScroll: true });
      return document.activeElement === stage.element ? { focused: true } : null;
    }
    return null;
  }

  const positionDistance = (first, next) => Math.hypot(first.x - next.x, first.y - next.y);

  function confirmsRecovery(s, capturedAt) {
    const anchor = s.lastVerifiedPose;
    if (s.missedHeads !== 1 || !anchor || !s.pose?.signal || !s.pose.body ||
      anchor.reference !== s.pose.reference) {
      return false;
    }
    const gap = capturedAt - anchor.t;
    return gap > 0 && gap <= 220 && anchor.t >= layoutChange &&
      positionDistance(anchor.head, s.head) <= 0.075 && positionDistance(anchor.body, s.pose.body) <= 0.075;
  }

  function verifiedCrossingDirection(s, capturedAt) {
    const anchor = s.lastVerifiedPose;
    const pose = s.pose;
    if (s.missedHeads || !anchor || anchor.t < layoutChange || !pose?.signal || !pose.body ||
        anchor.reference !== pose.reference) return 0;
    const dt = capturedAt - anchor.t;
    if (dt < 65 || dt > 120 || positionDistance(anchor.body, pose.body) > 0.025) return 0;

    const center = policy.settings.center;
    const previousError = anchor.signalX - center;
    const error = pose.signal.x - center;
    const direction = Math.sign(error);
    // Both poses must sit at least 0.15 rad from neutral on opposite sides.
    const minLean = 0.0255;
    const headDx = s.head.x - anchor.head.x;
    return Math.abs(error) >= minLean && previousError * direction <= -minLean &&
      headDx * direction >= 0.055 ? direction : 0;
  }

  function sceneCheck(s, now) {
    if (s.scene === 'over') return 'game-over';
    if (s.scene === 'unknown') return 'unknown';
    if (!s.head && now - s.lastHeadAt >= headCheckDelayMs) return 'head-lost';
  }

  function markTrackingGap(s) {
    s.controller.missing();
    s.poseController.missing();
    s.poseTracker?.missing();
    s.poseMissing++;
    s.pose = null;
  }

  function lostFocusState() {
    if (!document.hasFocus()) return 'inactive-window';
    return document.activeElement === document.body || document.activeElement === document.documentElement
      ? 'document' : 'other-element';
  }

  function restoreCanvasFocus(s, stage, now) {
    if (!s.continuous || !usesStream(s.controlMode) || s.focusRestoredAt || s.userMovedFocus ||
        !stage?.isConnected || !s.head || now - s.lastHeadAt > 220 || lostFocusState() !== 'document') {
      return false;
    }
    stage.focus({ preventScroll: true });
    if (document.activeElement !== stage) return false;

    s.focusRestoredAt = Date.now();
    s.lastKnownAt = now;
    s.head = null;
    s.lastVerifiedPose = null;
    s.missedHeads = 0;
    markTrackingGap(s);
    return true;
  }

  function observe(s, screen, image, now, capturedAt, lastInput) {
    const previous = s.scene;
    if (screen === previous) s.sceneCount++;
    else {
      s.scene = screen;
      s.sceneCount = 1;
      s.sceneSince = now;
      if (screen !== 'unknown') note(s, labels[screen]);
    }

    if (screen !== 'walking') {
      s.head = null;
      s.lastVerifiedPose = null;
      s.missedHeads = 0;
    }
    const pending = s.pending;
    if (pending) {
      const advanced =
        (pending.name === 'player' && ['title', 'ready'].includes(screen)) ||
        (pending.name === 'retry' && ['title', 'ready'].includes(screen)) ||
        (pending.name === 'space' && (pending.screen === 'title' ? screen === 'ready' : screen === 'walking'));
      if (advanced && s.sceneCount >= (screen === 'walking' ? 1 : 2)) s.pending = null;
      else {
        const timeout = pending.name === 'player' ? 23000 : 4200;
        if (now - pending.started > timeout) {
          return stopWith(labels[pending.screen] + ' command did not change the screen - safe stop');
        }
        return { status: labels[pending.screen] + ' command sent - checking screen change' };
      }
    }

    if (screen === 'unknown') {
      if (now - s.lastKnownAt > (s.walking ? 4200 : 23000)) {
        return stopWith('Game screen not recognized - safe stop');
      }
      // Hold the previous policy state, but invalidate velocity attribution
      // until a reliable observation arrives again.
      if (s.walking) markTrackingGap(s);
      return { status: s.geometry ? 'Waiting for game-screen recognition' : 'Scroll or zoom out until the game is fully visible' };
    }
    s.lastKnownAt = now;
    if (screen === 'walking') {
      if (!s.walking) {
        s.walking = true;
        s.tracked = 0;
        s.metrics = roundMetrics?.create();
        s.lastHeadAt = now;
        s.controller = policy.create();
        s.poseController = createPoseController(s.controlMode);
        s.poseTracker?.reset();
        s.poseMissing = 0;
        s.pose = null;
        s.lastVerifiedPose = null;
        s.missedHeads = 0;
        s.focusRestoredAt = 0;
      }
      const last = s.head;
      // Capture only the representative rejection stage for compact run summaries.
      const headTrace = (s.headDiagnostics || s.recordingOptions.save) ? {} : undefined;
      let verifiedBody;
      const recheck = s.controlMode === 'crossing-head-recheck' && last && s.lastVerifiedPose &&
        s.lastVerifiedPose.t >= layoutChange ? head => {
          verifiedBody = s.poseTracker?.recheckHead(image, head, capturedAt, headTrace);
          return !!verifiedBody;
        } : undefined;
      const scanStart = headTrace && performance.now();
      s.head = tracker.find(image, last, recheck, headTrace);
      if (headTrace) {
        headTrace.headScanMs = performance.now() - scanStart;
        if (s.head) {
          s.lastDiagnosticHead = s.head;
          if (verifiedBody) headTrace.headBodyCheck = 'passed';
        } else {
          headTrace.headRejectStage ??= 'unknown';
          headTrace.headLastX = s.lastDiagnosticHead?.x;
          headTrace.headLastY = s.lastDiagnosticHead?.y;
          headTrace.headAnchorUsed = !!last;
        }
        if (!s.head) s.metrics?.addHeadRejection(headTrace.headRejectStage);
        // Keep verbose per-frame CSV opt-in even when the summary is automatic.
        if (s.headDiagnostics) s.headTrace = headTrace;
      }
      if (!s.head) {
        s.missedHeads++;
        markTrackingGap(s);
        if (now - s.lastHeadAt > 4200) return stopWith('Head tracking lost without confirmed game over - safe stop');
        return { status: 'Checking head tracking and game-over state' };
      }
      s.lastHeadAt = now;
      s.tracked++;
      const usePose = s.controlMode !== 'head';
      s.pose = usePose
        ? s.poseTracker?.observe(image, s.head, capturedAt, verifiedBody) ?? null : null;
      const useRecovery = usesRecovery(s.controlMode);
      const verifiedRecovery = useRecovery && !last && confirmsRecovery(s, capturedAt);
      const crossingDirection = usesCrossingBrake(s.controlMode) && last
        ? verifiedCrossingDirection(s, capturedAt) : 0;
      s.missedHeads = 0;
      if (useRecovery) {
        s.lastVerifiedPose = s.pose?.signal && s.pose.body && Number.isFinite(s.pose.reference)
          ? { t: capturedAt, head: s.head, body: s.pose.body, reference: s.pose.reference, signalX: s.pose.signal.x }
          : null;
      }
      if (!last && !verifiedRecovery) {
        s.controller.missing();
        s.poseController.missing();
        return { status: 'Checking stork posture' };
      }
      // Keep the original head-X controller updated even while using the new
      // pose sensor, so a missing/invalid torso frame can switch back safely.
      const base = s.controller.step(s.head, capturedAt, lastInput);
      let selected = base;
      s.activeSignal='head';
      let poseDecision=null;
      if (usePose && s.pose?.signal) {
        if (s.poseMissing >= 3) s.poseController = createPoseController(s.controlMode);
        poseDecision=s.poseController.step(s.pose.signal, capturedAt, lastInput, crossingDirection);
        selected=poseDecision;
        s.activeSignal='pose';
        s.poseMissing=0;
      } else {
        s.poseController.missing();
        s.poseMissing++;
      }
      s.predictionLatencyMs=selected.latencyMs;
      const holdMs = verifiedRecovery ? Math.min(selected.holdMs, 32) : selected.holdMs;
      const timedPulse = usesTimedPulses(s.controlMode) && selected.action !== 0 &&
        (holdMs <= 35 || usesLongPulseDeadlines(s.controlMode));
      const motionStatus = verifiedRecovery ? 'Tracking recovered - balancing'
        : s.controlMode === 'pose' ? 'Body-lean control active' : 'Balancing';
      return { status: s.activeSignal === 'pose'
        ? motionStatus : usePose ? 'Awaiting body validation - using head control' : 'Automatic left/right control', ...selected,
        holdMs, verifiedRecovery: verifiedRecovery || undefined, timedPulse: timedPulse || undefined,
        headRechecked: verifiedBody ? true : undefined,
        baselineForecast: base.projected, poseForecast: poseDecision?.projected };
    }

    // The ready prompt appears before the game accepts the next Space press.
    if (s.sceneCount < 2 || (screen === 'ready' && now - s.sceneSince < 750)) {
      return { status: labels[screen] + ' - checking' };
    }
    if (screen === 'over') {
      if (s.walking) {
        s.walking = false;
        s.completed++;
        if (!s.continuous) return stopWith('Single round complete');
        if (s.completed >= s.recordingOptions.targetRounds) {
          return stopWith('Completed ' + s.completed + ' rounds - stopping automatically');
        }
      }
      return { status: 'Game over - clicking TRY AGAIN', ...command(s, 'retry', screen, now) };
    }
    if (s.walking) return stopWith('Unexpected screen while walking - safe stop');
    return screen === 'player'
      ? { status: 'Clicking WAFlash Play', ...command(s, 'player', screen, now) }
      : { status: labels[screen] + ' - pressing Space', ...command(s, 'space', screen, now) };
  }

  async function processFrame(s, message) {
    if (document.hidden || s.cancelled) return stopWith('Autopilot stopped');
    if (message.input) {
      s.input = message.input;
      if (['WAFlash Play', 'TRY AGAIN', 'Space'].includes(s.input.label)) {
        note(s, s.input.label + ' input');
      }
    }

    let current = layout();
    const { capturedAt, geometry, frame } = message;
    let image;
    let screen = 'unknown';
    if (current.player && sameGeometry(geometry, current.geometry)) screen = 'player';
    else if (frame && sameGeometry(geometry, current.geometry) &&
        Math.max(layoutChange, s.focusRestoredAt) < capturedAt) {
      image = await readFrame(frame, geometry);
      current = layout();
      if (sameGeometry(geometry, current.geometry) &&
          Math.max(layoutChange, s.focusRestoredAt) < capturedAt) screen = vision.scene(image);
    }

    if (run !== s || !s.active || s.cancelled || document.hidden) return stopWith('Autopilot stopped');
    s.geometry = current.geometry;
    const previous = { walking: s.walking, round: s.completed + 1, head: !!s.head, pose: !!s.pose?.signal };
    const pulse = takePulse(s, message.input);
    const now = Date.now();
    const stage = current.stage?.element;
    const atGame = document.activeElement === stage;
    if (s.headDiagnostics) s.headTrace = undefined;
    const restored = !atGame && previous.walking && screen === 'walking' && restoreCanvasFocus(s, stage, now);
    const result = restored ? { status: 'Keyboard focus restored - checking the screen', focusState: 'restored' }
      : observe(s, screen, image, now, message.observedAt ?? capturedAt, message.input || null);
    const decisionAt = Date.now();
    const lost = result.action && document.activeElement !== stage;
    if (lost) result.focusState = lostFocusState();
    if (previous.walking || s.walking) {
      const row = recordFrame(s, message, screen, result, previous, pulse, decisionAt);
      if (s.evidenceBuffer && image && geometry.canvasRect && sameGeometry(geometry, current.geometry) &&
          Math.max(layoutChange, s.focusRestoredAt) < capturedAt) {
        s.evidenceBuffer.add(row, frame, geometry);
      }
    }
    let roundEvent;
    if (!previous.walking && s.walking) {
      roundEvent = {
        type: 'start', round: previous.round, at: capturedAt, mode: s.controlMode,
        controllerVersion: s.controller.summary().controllerVersion
      };
    } else if (s.completed >= previous.round) {
      roundEvent = {
        type: 'game_over', at: capturedAt, metrics: s.metrics?.summary()
      };
    }
    if (result.status) status = result.status;
    render();
    if (lost) {
      return stopWith('Game lost keyboard focus - safe stop');
    }
    if (result.action) {
      s.expectedKey = { t: capturedAt, target: stage,
        code: result.action < 0 ? 'ArrowLeft' : 'ArrowRight' };
    }
    return roundEvent ? { ...result, roundEvent } : result;
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const s = run;
    if (message.id !== s?.id || !s.active) return;
    if (message.type === 'STORK_STOPPED') {
      finish(s, message.reason, message.input);
    } else if (message.type === 'STORK_LAYOUT') {
      if (document.hidden || s.cancelled) sendResponse(stopWith('Game tab inactive'));
      else {
        const { geometry, player } = layout();
        const stream = usesStream(s.controlMode) && s.walking
          ? { scrollX: window.scrollX, scrollY: window.scrollY, changedAt: Math.max(layoutChange, s.focusRestoredAt),
            sceneCheck: sceneCheck(s, Date.now()), alignTimes: alignsCapture(s.controlMode),
            extendedWait: extendedStreamWait(s.controlMode) }
          : undefined;
        sendResponse({ geometry, player: !!player, stream });
      }
    } else if (message.type === 'STORK_AUTHORIZE') {
      sendResponse(authorize(s, message.command));
    } else if (message.type === 'STORK_FRAME') {
      processFrame(s, message).then(sendResponse).catch(error => {
        sendResponse(stopWith('Frame processing error · ' + error.message));
      });
      return true;
    }
  });
  render();
  // Initial history is loaded after the panel is ready, never on the control loop.
  setTimeout(() => { void refreshRunLog(); }, 0);
})();
