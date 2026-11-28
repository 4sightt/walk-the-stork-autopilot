// Local-only, bounded diagnostics for comparing control policies.
// Durations are elapsed observed wall time, NOT measured game metres.
(() => {
  'use strict';
  const maxFrames = 24000;
  const runs = [];
  const frames = [];
  let cursor = 0, current = null, nextRun = 0;

  const finite = value => Number.isFinite(value) ? value : '';
  function beginRun(policy, capturedAt) {
    if (current) finishRun('interrupted', capturedAt);
    current = {
      run: ++nextRun, policy, startedAt: capturedAt, endedAt: null,
      result: 'active', frameCount: 0, missing: 0, left: 0, right: 0,
      neutral: 0, reversals: 0, flipSuppressed: 0, coasts: 0,
      longIntervals: 0, intervals: 0, intervalSum: 0, lastAt: null,
      lastAction: 0
    };
    return current.run;
  }
  function record(capturedAt, head, decision = null) {
    if (!current || !Number.isFinite(capturedAt)) return;
    const run = current;
    const dtMs = run.lastAt == null ? null : capturedAt - run.lastAt;
    run.lastAt = capturedAt;
    if (Number.isFinite(dtMs) && dtMs >= 0) {
      run.intervals++;
      run.intervalSum += dtMs;
      if (dtMs > 240) run.longIntervals++;
    }
    run.frameCount++;
    if (!head) run.missing++;
    const action = decision?.action ?? 0;
    if (action === -1) run.left++;
    else if (action === 1) run.right++;
    else run.neutral++;
    if (action && run.lastAction && action !== run.lastAction) run.reversals++;
    if (action) run.lastAction = action;
    if (decision?.flipSuppressed) run.flipSuppressed++;
    if (decision?.coast) run.coasts++;
    const entry = {
      run: run.run, policy: run.policy, elapsedMs: capturedAt - run.startedAt,
      dtMs: finite(dtMs), headX: finite(head?.x), headY: finite(head?.y),
      speed: finite(decision?.speed), projected: finite(decision?.projected),
      action, holdMs: finite(decision?.holdMs),
      coast: decision?.coast ? 1 : 0,
      flipSuppressed: decision?.flipSuppressed ? 1 : 0
    };
    if (frames.length < maxFrames) frames.push(entry);
    else { frames[cursor] = entry; cursor = (cursor + 1) % maxFrames; }
  }
  function finishRun(result, capturedAt) {
    if (!current) return null;
    const run = current;
    current = null;
    run.endedAt = Math.max(run.startedAt, Number.isFinite(capturedAt) ? capturedAt : run.lastAt ?? run.startedAt);
    run.result = result;
    // Keep completed and interrupted runs separate; do not count an interrupted
    // run as a failure of the controller.
    const summary = {
      run: run.run, policy: run.policy, result: run.result,
      durationSec: +((run.endedAt - run.startedAt)/1000).toFixed(2),
      frameCount: run.frameCount, missing: run.missing,
      left: run.left, right: run.right, neutral: run.neutral,
      reversals: run.reversals, flipSuppressed: run.flipSuppressed,
      coasts: run.coasts, meanDtMs: run.intervals ? +(run.intervalSum/run.intervals).toFixed(1) : '',
      longIntervals: run.longIntervals,
      metres: '' // No reliable numeric score reader yet.
    };
    runs.push(summary);
    if (runs.length > 500) runs.shift();
    return summary;
  }
  function snapshot() {
    const done = runs.filter(run => run.result === 'gameover');
    const policies = {};
    for (const mode of ['baseline', 'predictive']) {
      const valid = done.filter(run => run.policy === mode);
      const durations = valid.map(run => run.durationSec).sort((a,b) => a-b);
      policies[mode] = {
        completed: valid.length,
        medianSec: durations.length
          ? +((durations[(durations.length-1)>>1] + durations[durations.length>>1])/2).toFixed(1)
          : null
      };
    }
    return { runs: runs.length, active: !!current, storedFrames: frames.length, policies };
  }
  const fields = {
    runs: ['run','policy','result','durationSec','frameCount','missing','left','right',
      'neutral','reversals','flipSuppressed','coasts','meanDtMs','longIntervals','metres'],
    frames: ['run','policy','elapsedMs','dtMs','headX','headY','speed','projected',
      'action','holdMs','coast','flipSuppressed']
  };
  function csv(kind) {
    if (!fields[kind]) throw new Error('Unknown CSV type');
    const columns = fields[kind];
    const source = kind === 'runs' ? runs : frames.length < maxFrames
      ? frames : frames.slice(cursor).concat(frames.slice(0,cursor));
    const cell = value => {
      const raw = String(value ?? '');
      return /[",\r\n]/.test(raw) ? '"' + raw.replace(/"/g,'""') + '"' : raw;
    };
    return [columns.join(','), ...source.map(row => columns.map(key => cell(row[key])).join(','))].join('\r\n') + '\r\n';
  }
  function download(kind) {
    const data = csv(kind);
    const url = URL.createObjectURL(new Blob(['\ufeff',data],{type:'text/csv;charset=utf-8'}));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'walk-the-stork-' + kind + '-' + new Date().toISOString().replace(/[:.]/g,'-') + '.csv';
    document.documentElement.appendChild(anchor);
    try { anchor.click(); } finally {
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }
  globalThis.__storkAutopilotMetrics = {
    beginRun, record, finishRun, snapshot, csv, download
  };
})();