// Observes the game and authorizes an input only for the screen that needs it.
(() => {
  'use strict';

  if (location.origin !== 'https://waflash.org' || !/^\/2825\/?$/.test(location.pathname)) return;
  const vision = globalThis.__storkAutopilotVision;
  const policy = globalThis.__storkAutopilotCore;
  const poseVision = globalThis.__storkAutopilotPose;
  const diagnostics = globalThis.__storkAutopilotDiagnostics;
  const canvas = document.createElement('canvas');
  canvas.width = vision.width;
  canvas.height = vision.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const tracker = vision.createTracker();
  const root = document.createElement('div');
  root.id = 'stork-autopilot-panel';
  root.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:2147483646';
  root.attachShadow({ mode: 'open' }).innerHTML = [
    '<style>',
    '*{box-sizing:border-box}',
    'section{width:300px;max-width:calc(100vw - 24px);background:#16202e;color:#f1f5fa;',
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
    '</style>',
    '<section><h3>Walk the Stork Autopilot</h3>',
    '<p id="status" role="status">자동 시작 대기</p><p id="count"></p>',
    '<div class="row"><label for="controlMode">제어 방식</label><select id="controlMode">',
    '<option value="head" selected>기존 머리 위치 (기준)</option>',
    '<option value="pose">머리·몸통 기울기 (시험)</option>',
    '<option value="distance">장거리 · 선제 제동 (시험)</option>',
    '<option value="damped">장거리 · 중심 감쇠 (시험)</option>',
    '<option value="fast">장거리 · 실시간 관측 (시험)</option>',
    '<option value="synced">장거리 · 관측 보정 (시험)</option>',
    '<option value="recover">장거리 · 추적 복귀 (시험)</option>',
    '<option value="timed">장거리 · 펄스 보정 (시험)</option>',
    '<option value="crossing">장거리 · 급반전 제동 (시험)</option></select></div>',
    '<div class="row"><button id="exportTrace">진단 CSV 내보내기</button></div>',
    '<div class="row"><button id="single">한 판 자동 시작</button>',
    '<button id="continuous">연속 자동 주행</button><button id="stop">정지</button></div>',
    '<details id="details"><summary>진단</summary><pre id="diagnostic"></pre></details></section>'
  ].join('\n');
  document.documentElement.appendChild(root);
  const $ = id => root.shadowRoot.getElementById(id);
  const labels = {
    player: 'WAFlash 재생 버튼', title: '게임 제목', ready: '출발 준비',
    walking: '주행', over: '게임 오버', unknown: '화면 판정 대기'
  };
  const modeLabels = {
    head: '머리 위치 기준', pose: '몸통 기울기 시험',
    distance: '장거리 선제 제동 시험', damped: '장거리 중심 감쇠 시험',
    fast: '장거리 실시간 관측 시험', synced: '장거리 관측 보정 시험',
    recover: '장거리 추적 복귀 시험', timed: '장거리 펄스 보정 시험',
    crossing: '장거리 급반전 제동 시험'
  };
  const usesTimedPulses = mode => mode === 'timed' || mode === 'crossing';
  const usesRecovery = mode => mode === 'recover' || usesTimedPulses(mode);
  const alignsCapture = mode => mode === 'synced' || usesRecovery(mode);
  const usesStream = mode => mode === 'fast' || alignsCapture(mode);
  const headCheckDelayMs = 250;
  const createPoseController = mode => policy.create({
    earlyBrake: mode === 'distance',
    centerDamping: mode === 'damped' || usesStream(mode)
  });

  let run;
  let status = '자동 시작 대기';
  let layoutChange = 0;
  const changed = () => { layoutChange = Date.now(); };
  window.addEventListener('resize', changed);
  document.addEventListener('scroll', changed, { capture: true, passive: true });
  window.visualViewport?.addEventListener('resize', changed);
  window.visualViewport?.addEventListener('scroll', changed);

  function render() {
    $('status').textContent = status;
    $('count').textContent = '완료한 판 ' + (run?.completed || 0);
    $('single').disabled = $('continuous').disabled = !!run?.active;
    $('stop').disabled = !run?.active || run.cancelled;
    $('controlMode').disabled = !!run?.active;
    $('exportTrace').disabled = !!run?.active || !(run?.trace?.length);
    if (!$('details').open || !run) return;

    const formatRect = rect => rect && [rect.left, rect.top, rect.width, rect.height].map(Math.round).join(', ');
    const bounds = formatRect(run.geometry?.rect);
    const head = run.head && [run.head.x, run.head.y].map(value => value.toFixed(3)).join(', ');
    const input = run.input;
    $('diagnostic').textContent = [
      '화면 ' + labels[run.scene] + ' · 경계 ' + (bounds || '—'),
      ...(bounds ? ['캔버스 ' + formatRect(run.geometry.canvasRect)] : []),
      '머리 ' + (head || '—') + ' · 판 내 감지 ' + run.tracked,
      '방식 ' + modeLabels[run.controlMode] +
        ' · 실제 입력 ' + (run.activeSignal || '—'),
      '몸통 ' + (run.pose?.body
        ? [run.pose.body.x, run.pose.body.y].map(v=>v.toFixed(3)).join(', ')
        : '미감지') +
        ' · 각도 ' + (Number.isFinite(run.pose?.angle) ? run.pose.angle.toFixed(3) : '—') +
        ' · 기준각 ' + (Number.isFinite(run.pose?.reference) ? run.pose.reference.toFixed(3) : '—'),
      '관측 데이터 ' + (run.trace?.length || 0) + '프레임' +
        ' · 예측 지연 ' + (Number.isFinite(run.predictionLatencyMs)
          ? run.predictionLatencyMs + 'ms' : '—'),
      '마지막 입력 ' + (input ? input.label + ' · ' + input.ms + 'ms' : '—'),
      ...run.events
    ].join('\n');
  }

  function note(s, message) {
    s.events.unshift(message);
    s.events.length = Math.min(s.events.length, 6);
  }

  function finish(s, reason, input) {
    const pulse = takePulse(s, input);
    if (s.walking || pulse.pulseId) {
      appendTrace(s, {
        run: s.completed + 1, t: Date.now(), mode: s.controlMode,
        event: 'session-stop', screen: s.scene, stopReason: reason, ...pulse
      });
    }
    s.active = false;
    s.head = null;
    status = reason;
    note(s, reason);
    render();
  }

  function begin(continuous) {
    if (run?.active || document.hidden) return;
    const value = $('controlMode').value;
    const controlMode = Object.hasOwn(modeLabels, value) ? value : 'head';
    const s = {
      id: crypto.randomUUID(), active: true, cancelled: false, continuous, controlMode, scene: 'unknown',
      sceneCount: 0, sceneSince: 0, completed: 0, tracked: 0, head: null, geometry: null, input: null,
      controller: policy.create(), poseController: createPoseController(controlMode),
      poseTracker: poseVision?.createPoseTracker(), pose: null, poseMissing: 0,
      lastVerifiedPose: null, missedHeads: 0,
      focusRestoredAt: 0, userMovedFocus: false,
      activeSignal: '—', trace: [], walking: false, pending: null, authorized: null,
      lastHeadAt: 0, lastKnownAt: Date.now(), events: []
    };
    run = s;
    status = '게임 화면 확인 중';
    render();
    const stage = vision.discoverStage();
    stage?.element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    stage?.element.focus({ preventScroll: true });
    chrome.runtime.sendMessage({ type: 'STORK_START', id: s.id }).then(reply => {
      if (run === s && s.active && !reply?.ok) finish(s, '시작 실패 · ' + (reply?.message || '응답 없음'));
    }).catch(error => {
      if (run === s && s.active) finish(s, '시작 실패 · ' + error.message);
    });
  }

  async function stop(reason) {
    const s = run;
    if (!s?.active || s.cancelled) return;
    s.cancelled = true;
    status = '안전 정지 중';
    render();
    try {
      await chrome.runtime.sendMessage({ type: 'STORK_STOP', id: s.id, reason });
      if (run === s && s.active) finish(s, reason);
    } catch (error) {
      if (run === s && s.active) finish(s, '정지 요청 실패 · ' + error.message);
    }
  }

  $('single').addEventListener('click', () => begin(false));
  $('continuous').addEventListener('click', () => begin(true));
  $('stop').addEventListener('click', () => { void stop('사용자 정지'); });
  $('details').addEventListener('toggle', render);
  $('exportTrace').addEventListener('click', () => {
    if (!run || run.active || !run.trace.length) return;
    const url = URL.createObjectURL(new Blob([diagnostics.csv(run.trace)], {type:'text/csv;charset=utf-8'}));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'waflash-controller-diagnostics.csv';
    document.documentElement.appendChild(a);
    try { a.click(); } finally {
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  });
  $('details').addEventListener('mousedown', event => {
    if (run?.active && event.target.tagName === 'SUMMARY') event.preventDefault();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) void stop('게임 탭 비활성화');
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
    s.trace.push(row);
    if (s.trace.length > 2400) s.trace.shift();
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

    appendTrace(s, {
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
      timedPulse: decision.timedPulse,
      focusState: decision.focusState,
      ...pulse,
      ...(decision.controllerVersion ? diagnostics.decisionFields(decision) : {})
    });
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
          return stopWith(labels[pending.screen] + ' 입력 후 화면 전환 미확인 · 안전 정지');
        }
        return { status: labels[pending.screen] + ' 입력 후 화면 전환 확인 중' };
      }
    }

    if (screen === 'unknown') {
      if (now - s.lastKnownAt > (s.walking ? 4200 : 23000)) {
        return stopWith('게임 화면을 확인하지 못함 · 안전 정지');
      }
      // Hold the previous policy state, but invalidate velocity attribution
      // until a reliable observation arrives again.
      if (s.walking) markTrackingGap(s);
      return { status: s.geometry ? '게임 화면 판정 대기' : '게임 영역이 화면에 들어오도록 스크롤하거나 확대 비율을 낮춰 주세요' };
    }
    s.lastKnownAt = now;
    if (screen === 'walking') {
      if (!s.walking) {
        s.walking = true;
        s.tracked = 0;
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
      s.head = tracker.find(image, last);
      if (!s.head) {
        s.missedHeads++;
        markTrackingGap(s);
        if (now - s.lastHeadAt > 4200) return stopWith('황새 추적 소실 후 게임 오버 미확인 · 안전 정지');
        return { status: '황새 추적 또는 게임 오버 확인 중' };
      }
      s.lastHeadAt = now;
      s.tracked++;
      const usePose = s.controlMode !== 'head';
      s.pose = usePose
        ? s.poseTracker?.observe(image, s.head, capturedAt) ?? null : null;
      const useRecovery = usesRecovery(s.controlMode);
      const verifiedRecovery = useRecovery && !last && confirmsRecovery(s, capturedAt);
      const crossingDirection = s.controlMode === 'crossing' && last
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
        return { status: '황새 자세 확인 중' };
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
      const timedPulse = usesTimedPulses(s.controlMode) && selected.action !== 0 && holdMs <= 35;
      const motionStatus = verifiedRecovery ? '추적 복귀 · 장거리 제어 중'
        : s.controlMode === 'pose' ? '몸통 기울기 제어 중' : '장거리 제어 중';
      return { status: s.activeSignal === 'pose'
        ? motionStatus : usePose ? '몸통 검증 대기 · 기존 제어 유지' : '좌우 자동 제어 중', ...selected,
        holdMs, verifiedRecovery: verifiedRecovery || undefined, timedPulse: timedPulse || undefined,
        baselineForecast: base.projected, poseForecast: poseDecision?.projected };
    }

    // The ready prompt appears before the game accepts the next Space press.
    if (s.sceneCount < 2 || (screen === 'ready' && now - s.sceneSince < 750)) {
      return { status: labels[screen] + ' 확인 중' };
    }
    if (screen === 'over') {
      if (s.walking) {
        s.walking = false;
        s.completed++;
        if (!s.continuous) return stopWith('한 판 종료 · 완료 1회');
      }
      return { status: '게임 오버 · TRY AGAIN 클릭', ...command(s, 'retry', screen, now) };
    }
    if (s.walking) return stopWith('주행 중 예상하지 못한 화면 전환 · 안전 정지');
    return screen === 'player'
      ? { status: 'WAFlash 재생 버튼 클릭', ...command(s, 'player', screen, now) }
      : { status: labels[screen] + ' · 스페이스바 입력', ...command(s, 'space', screen, now) };
  }

  async function processFrame(s, message) {
    if (document.hidden || s.cancelled) return stopWith('자동 주행 정지');
    if (message.input) {
      s.input = message.input;
      if (['WAFlash 재생', 'TRY AGAIN', 'Space'].includes(s.input.label)) {
        note(s, s.input.label + ' 입력');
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

    if (run !== s || !s.active || s.cancelled || document.hidden) return stopWith('자동 주행 정지');
    s.geometry = current.geometry;
    const previous = { walking: s.walking, round: s.completed + 1, head: !!s.head, pose: !!s.pose?.signal };
    const pulse = takePulse(s, message.input);
    const now = Date.now();
    const stage = current.stage?.element;
    const atGame = document.activeElement === stage;
    const restored = !atGame && previous.walking && screen === 'walking' && restoreCanvasFocus(s, stage, now);
    const result = restored ? { status: '키보드 포커스 복귀 · 화면 재확인 중', focusState: 'restored' }
      : observe(s, screen, image, now, message.observedAt ?? capturedAt, message.input || null);
    const decisionAt = Date.now();
    const lost = result.action && document.activeElement !== stage;
    if (lost) result.focusState = lostFocusState();
    if (previous.walking || s.walking) {
      recordFrame(s, message, screen, result, previous, pulse, decisionAt);
    }
    if (result.status) status = result.status;
    render();
    if (lost) {
      return stopWith('게임이 키보드 포커스를 잃음 · 안전 정지');
    }
    if (result.action) {
      s.expectedKey = { t: capturedAt, target: stage,
        code: result.action < 0 ? 'ArrowLeft' : 'ArrowRight' };
    }
    return result;
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const s = run;
    if (message.id !== s?.id || !s.active) return;
    if (message.type === 'STORK_STOPPED') {
      finish(s, message.reason, message.input);
    } else if (message.type === 'STORK_LAYOUT') {
      if (document.hidden || s.cancelled) sendResponse(stopWith('게임 탭 비활성화'));
      else {
        const { geometry, player } = layout();
        const stream = usesStream(s.controlMode) && s.walking
          ? { scrollX: window.scrollX, scrollY: window.scrollY, changedAt: Math.max(layoutChange, s.focusRestoredAt),
            sceneCheck: sceneCheck(s, Date.now()), alignTimes: alignsCapture(s.controlMode) }
          : undefined;
        sendResponse({ geometry, player: !!player, stream });
      }
    } else if (message.type === 'STORK_AUTHORIZE') {
      sendResponse(authorize(s, message.command));
    } else if (message.type === 'STORK_FRAME') {
      processFrame(s, message).then(sendResponse).catch(error => {
        sendResponse(stopWith('영상 처리 오류 · ' + error.message));
      });
      return true;
    }
  });
  render();
})();
