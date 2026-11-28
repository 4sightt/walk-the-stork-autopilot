// Compact per-round metrics; no unbounded frame archive or capture requests.
(() => {
  'use strict';
  const hist = () => new Uint32Array(501);
  const add = (bins, value) => {
    if (!Number.isFinite(value) || value < 0) return;
    bins[Math.min(500, Math.round(value))]++;
  };
  const percentile = (bins, fraction) => {
    const total = bins.reduce((sum, n) => sum + n, 0);
    if (!total) return null;
    const target = Math.ceil(total * fraction);
    let count = 0;
    for (let i = 0; i < bins.length; i++) {
      count += bins[i];
      if (count >= target) return i;
    }
    return null;
  };
  function create() {
    let frames = 0, headMisses = 0, headReacquires = 0, bodyMisses = 0;
    let reversalsBlocked = 0, velocityJumps = 0, headRechecks = 0;
    let pulseCount = 0, measuredPulses = 0, overshoot10ms = 0, maxGapMs = 0;
    const gaps = hist(), holdErrors = hist();
    const tail = [];
    const headRejectStages = Object.create(null);
    function addFrame(row) {
      if (row.screen !== 'walking' && row.event !== 'game-over') return;
      frames++;
      if (row.tracking === 'head-lost') headMisses++;
      if (row.tracking === 'reacquired') headReacquires++;
      if (row.poseTracking === 'lost') bodyMisses++;
      if (row.decisionReason === 'cooldown') reversalsBlocked++;
      if (row.velocityFallback === 'jump') velocityJumps++;
      if (row.headRechecked) headRechecks++;
      if (Number.isFinite(row.frameIntervalMs) && row.frameIntervalMs >= 0) {
        add(gaps, row.frameIntervalMs);
        maxGapMs = Math.max(maxGapMs, row.frameIntervalMs);
      }
      if (Number.isFinite(row.pulseId)) {
        pulseCount++;
        if (Number.isFinite(row.requestedPulseMs) && Number.isFinite(row.keyDownEventAt) &&
            Number.isFinite(row.keyUpEventAt) && row.keyUpEventAt >= row.keyDownEventAt) {
          const excess = row.keyUpEventAt - row.keyDownEventAt - row.requestedPulseMs;
          add(holdErrors, Math.abs(excess));
          measuredPulses++;
          if (excess > 10) overshoot10ms++;
        }
      }
      // Bounded pre-fall evidence, without screenshots or full-frame persistence.
      // Retain roughly the last 6–8 seconds of decisions for each completed
      // round. This bounded telemetry is enough to inspect a fall without
      // keeping screenshots or unlimited frame CSVs.
      tail.push({
        t: row.t, screen: row.screen, tracking: row.tracking, poseTracking: row.poseTracking,
        signal: row.signal, headX: row.headX, bodyX: row.bodyX, angle: row.angle,
        pseudoX: row.pseudoX, poseForecast: row.poseForecast,
        action: row.action, requestedAction: row.requestedAction, holdMs: row.holdMs,
        speed: row.speed, velocityFallback: row.velocityFallback,
        decisionReason: row.decisionReason, frameIntervalMs: row.frameIntervalMs,
        captureSource: row.captureSource, focusState: row.focusState,
        requestedPulseMs: row.requestedPulseMs,
        keyDownEventAt: row.keyDownEventAt, keyUpEventAt: row.keyUpEventAt
      });
      if (tail.length > 80) tail.shift();
    }
    function addHeadRejection(stage) {
      const name = typeof stage === 'string' && /^[a-z-]{1,30}$/.test(stage) ? stage : 'unknown';
      headRejectStages[name] = (headRejectStages[name] ?? 0) + 1;
    }
    function summary() {
      return {
        frames, headMisses, headReacquires, bodyMisses, reversalsBlocked,
        velocityJumps, headRechecks, pulseCount, measuredPulses, overshoot10ms,
        maxGapMs, decisionGapP90Ms: percentile(gaps, .9),
        headRejectStages: { ...headRejectStages },
        pulseAbsErrorP90Ms: percentile(holdErrors, .9),
        tail: tail.slice()
      };
    }
    return { addFrame, addHeadRejection, summary };
  }
  globalThis.__storkAutopilotRunMetrics = { create };
})();
