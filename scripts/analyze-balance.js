'use strict';

const { readFileSync } = require('node:fs');

// These are observation screens for reviewing traces, independent of the
// controller's urgency and deadzone thresholds.
const limits = {
  pose: { danger: 0.45, outwardSpeed: 0.40 },
  head: { danger: 0.08, outwardSpeed: 0.10 }
};
const maxObservationGapMs = 350;
const swingWindowMs = 500;
const tailMs = 5000;

function parseCsv(source) {
  const records = [];
  let row = [];
  let field = '';
  let quoted = false;
  source = source.replace(/^\uFEFF/, '');
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === '"') {
      if (quoted && source[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (!quoted && (char === ',' || char === '\n' || char === '\r')) {
      row.push(field);
      field = '';
      if (char !== ',') {
        if (row.some(Boolean)) records.push(row);
        row = [];
        if (char === '\r' && source[i + 1] === '\n') i++;
      }
    } else {
      field += char;
    }
  }
  if (quoted) throw new Error('Unterminated quoted CSV field');
  if (row.length || field) records.push([...row, field]);
  const headers = records.shift() || [];
  if (!['run', 't', 'signal', 'action'].every(key => headers.includes(key))) {
    throw new Error('Expected a WAFlash diagnostics CSV with run, t, signal and action columns');
  }
  return records.map(fields => {
    if (fields.length !== headers.length) throw new Error('CSV row does not match its header');
    return Object.fromEntries(headers.map((header, i) => [header, fields[i]]));
  });
}

function number(row, field) {
  const value = row?.[field];
  if (value == null || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function round(value) {
  return value == null ? null : Math.round(value * 1000) / 1000;
}

function distribution(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  function percentile(p) {
    if (!sorted.length) return null;
    const index = (sorted.length - 1) * p;
    const lower = Math.floor(index);
    return round(sorted[lower] + (sorted[Math.ceil(index)] - sorted[lower]) * (index - lower));
  }
  return { n: sorted.length, median: percentile(0.5), p90: percentile(0.90), max: percentile(1) };
}

function span(end, start) {
  return end != null && start != null && end >= start ? end - start : null;
}

function observationTime(row) {
  return number(row, 'observedAt') ?? number(row, 't');
}

function state(row, kind) {
  if (kind === 'pose') {
    const angle = number(row, 'angle');
    const reference = number(row, 'reference');
    return angle === null || reference === null ? null : angle - reference;
  }
  const head = number(row, 'headX');
  return head === null ? null : head - 0.54;
}

function transition(first, second, kind) {
  const from = state(first, kind);
  const to = state(second, kind);
  const dt = span(observationTime(second), observationTime(first));
  if (from === null || to === null || !dt || dt > maxObservationGapMs ||
      second.tracking === 'reacquired' ||
      (kind === 'pose' && second.poseTracking === 'reacquired') ||
      (kind === 'pose' && number(first, 'reference') !== number(second, 'reference'))) return null;
  return { from, to, dt, speed: (to - from) * 1000 / dt };
}

function risk(row, previous) {
  const kind = state(row, 'pose') === null ? 'head' : 'pose';
  const error = state(row, kind);
  if (error === null) return null;
  const move = transition(previous, row, kind);
  const danger = Math.abs(error) >= limits[kind].danger;
  const outward = danger && !!move && move.speed * Math.sign(error) >= limits[kind].outwardSpeed;
  return { kind, error, speed: move?.speed ?? null, danger, outward };
}

function directions(rows, field) {
  return {
    left: rows.filter(row => number(row, field) === -1).length,
    right: rows.filter(row => number(row, field) === 1).length
  };
}

function shortPulseTiming(rows, decisions) {
  const targets = new Map();
  for (const row of decisions) {
    const target = number(row, 'holdMs');
    if (target >= 15 && target <= 35 && Math.abs(number(row, 'action')) === 1) {
      targets.set(number(row, 't'), target);
    }
  }
  const groups = new Map();
  for (const row of rows) {
    const target = targets.get(number(row, 'pulseDecisionT'));
    const delivered = span(number(row, 'keyUpEventAt'), number(row, 'keyDownEventAt'));
    if (target === undefined || delivered === null) continue;
    if (!groups.has(target)) groups.set(target, []);
    groups.get(target).push(delivered);
  }
  return Object.fromEntries([...groups].map(([target, delivered]) => [target, {
    deliveredMs: distribution(delivered), errorMs: distribution(delivered.map(ms => ms - target))
  }]));
}

function inspectPulses(rows, tailStart, tailEnd) {
  const byTime = new Map(rows.flatMap((row, i) => number(row, 'action') === null ? [] : [[number(row, 't'), i]]));
  const pulses = rows.filter(row => {
    const source = number(row, 'pulseDecisionT');
    return source !== null && source >= tailStart && source <= tailEnd;
  });
  const result = {
    directions: directions(pulses, 'pulseAction'),
    requestedMs: [], domHoldMs: [], commandEnvelopeMs: [], commandDownToObservationMs: [],
    domDownToObservationMs: [], domUpToObservationMs: [], decisionToDownSentMs: [],
    motion: { pose: { withPulse: 0, againstPulse: 0, zero: 0 },
      head: { withPulse: 0, againstPulse: 0, zero: 0 } },
    oppositeSwingEvents: []
  };
  const swingTargets = new Set();
  for (const pulse of pulses) {
    const sourceT = number(pulse, 'pulseDecisionT');
    const sourceIndex = byTime.get(sourceT);
    const source = rows[sourceIndex];
    const action = number(pulse, 'pulseAction');
    const down = number(pulse, 'keyDownEventAt');
    const up = number(pulse, 'keyUpEventAt');
    const downSent = number(pulse, 'keyDownSentAt');
    const upAck = number(pulse, 'keyUpAckAt');
    const observeT = pulse.event === 'session-stop' ? null : observationTime(pulse);
    result.requestedMs.push(number(source, 'holdMs'));
    result.domHoldMs.push(span(up, down));
    result.commandEnvelopeMs.push(span(upAck, downSent));
    result.commandDownToObservationMs.push(span(observeT, downSent));
    result.domDownToObservationMs.push(span(observeT, down));
    result.domUpToObservationMs.push(span(observeT, up));
    result.decisionToDownSentMs.push(span(downSent, number(source, 'decisionAt')));
    if (sourceIndex === undefined || !action || observeT === null || upAck === null || observeT < upAck) continue;
    const kind = state(source, 'pose') === null ? 'head' : 'pose';
    const next = rows[sourceIndex + 1];
    const move = next === pulse ? transition(source, pulse, kind) : null;
    if (!move) continue;
    const direction = action * (move.to - move.from);
    result.motion[kind][direction > 0 ? 'withPulse' : direction < 0 ? 'againstPulse' : 'zero']++;

    // A swing is observational. Attribute at most one candidate to a target
    // sample, and stop following the pulse at a new opposite command or gap.
    const threshold = limits[kind].danger;
    if (Math.abs(move.from) < threshold || action !== -Math.sign(move.from)) continue;
    for (let i = sourceIndex + 1; i < rows.length; i++) {
      const candidate = rows[i];
      const time = number(candidate, 't');
      if (time > tailEnd || time - sourceT > swingWindowMs ||
          !transition(rows[i - 1], candidate, kind)) break;
      const error = state(candidate, kind);
      if (Math.sign(error) === action && Math.abs(error) >= threshold) {
        if (!swingTargets.has(time)) {
          swingTargets.add(time);
          result.oppositeSwingEvents.push({ kind, sincePulseMs: round(time - (down ?? downSent ?? sourceT)),
            from: round(move.from), to: round(error) });
        }
        break;
      }
      if (number(candidate, 'action') === -action) break;
    }
  }
  for (const [key, value] of Object.entries(result)) {
    if (Array.isArray(value) && key !== 'oppositeSwingEvents') result[key] = distribution(value);
  }
  return result;
}

function analyzeRun(id, rows) {
  const decisions = rows.filter(row => number(row, 'action') !== null);
  const lastTracked = decisions.at(-1);
  const firstTrackT = number(decisions[0], 't');
  const lastTrackT = number(lastTracked, 't');
  const end = rows.findLast(row => row.event === 'game-over' || row.event === 'session-stop');
  const firstOver = rows.find(row => row.screen === 'over');
  const overDecisionSpan = span(number(end, 'decisionAt'), number(firstOver, 'decisionAt'));
  const start = lastTrackT === null ? Infinity : lastTrackT - tailMs;
  const tail = rows.filter(row => number(row, 't') >= start && number(row, 't') <= lastTrackT);
  const tailDecisions = tail.filter(row => number(row, 'action') !== null);
  const captureSources = Object.fromEntries(['stream', 'screenshot'].map(source => [
    source, distribution(decisions.filter(row => row.captureSource === source)
      .map(row => span(number(row, 'captureDoneAt'), number(row, 't'))))
  ]));
  const pulseByDecision = new Map(rows.flatMap(row => {
    const t = number(row, 'pulseDecisionT');
    return t === null ? [] : [[t, row]];
  }));
  const reasons = { cooldown: 0, coast: 0, deadzone: 0, unclassified: 0 };
  const neutral = { danger: 0, outward: 0, reasons, suppressed: { cooldown: 0, coast: 0 } };
  const outwardEpisodes = [];
  let episode;
  let modeSwitches = 0;
  let previousDecision;
  let posePeak = 0;
  let poseSpeedPeak = 0;
  let poseSamples = 0;
  let poseSpeedSamples = 0;
  let dangerFrames = 0;

  for (let i = 0; i < tail.length; i++) {
    const row = tail[i];
    const t = number(row, 't');
    const pose = state(row, 'pose');
    const poseMove = transition(tail[i - 1], row, 'pose');
    if (pose !== null) { poseSamples++; posePeak = Math.max(posePeak, Math.abs(pose)); }
    if (poseMove) { poseSpeedSamples++; poseSpeedPeak = Math.max(poseSpeedPeak, Math.abs(poseMove.speed)); }
    if (row.signal) {
      if (previousDecision && row.signal !== previousDecision) modeSwitches++;
      previousDecision = row.signal;
    }
    const observation = risk(row, tail[i - 1]);
    const action = number(row, 'action');
    if (observation?.danger) {
      dangerFrames++;
      if (action === 0) {
        neutral.danger++;
        if (observation.outward) neutral.outward++;
        const reason = row.decisionReason;
        reasons[Object.hasOwn(reasons, reason) ? reason : 'unclassified']++;
        if (Object.hasOwn(neutral.suppressed, reason) && number(row, 'requestedAction')) {
          neutral.suppressed[reason]++;
        }
      }
    }

    if (episode && (!observation?.danger || observation.kind !== episode.kind ||
        Math.sign(observation.error) !== episode.side || observation.speed === null)) {
      outwardEpisodes.push(episode);
      episode = null;
    }
    if (!episode && observation?.outward) {
      episode = { kind: observation.kind, side: Math.sign(observation.error),
        startedAt: t, correctionDecisionMs: null, correctionDownMs: null, correctionTiming: null };
    }
    if (!episode) continue;
    if (episode.correctionDecisionMs === null && action === -episode.side) {
      episode.correctionDecisionMs = t - episode.startedAt;
    }
    const pulse = pulseByDecision.get(t);
    if (episode.correctionDownMs === null && number(pulse, 'pulseAction') === -episode.side) {
      const eventAt = number(pulse, 'keyDownEventAt');
      episode.correctionDownMs = span(eventAt ?? number(pulse, 'keyDownSentAt'), episode.startedAt);
      if (episode.correctionDownMs !== null) episode.correctionTiming = eventAt === null ? 'dispatch' : 'dom';
    }
  }
  if (episode) outwardEpisodes.push(episode);

  return {
    run: id, mode: rows[0].mode, rows: rows.length, decisions: decisions.length,
    poseDecisions: decisions.filter(row => row.signal === 'pose').length,
    trackedSeconds: round(lastTrackT === null ? null : (lastTrackT - firstTrackT) / 1000),
    startRetained: rows[0].event === 'run-start',
    end: end?.event || 'unconfirmed',
    stopReason: end?.stopReason || null,
    lastDecisionToEndMs: end ? span(number(end, 't'), lastTrackT) : null,
    overConfirmationMs: end?.event === 'game-over'
      ? overDecisionSpan ?? span(number(end, 't'), number(firstOver, 't')) : null,
    requested: directions(decisions, 'action'),
    reversalBrakes: decisions.filter(row => row.decisionReason === 'reversal-brake').length,
    crossingBrakes: decisions.filter(row => row.decisionReason === 'crossing-brake').length,
    dampedPulses: decisions.filter(row => number(row, 'unshapedHoldMs') !== null).length,
    captureSources,
    sceneChecks: Object.fromEntries(['unknown', 'head-lost', 'game-over'].map(reason => [
      reason, rows.filter(row => row.sceneCheck === reason).length
    ])),
    supersededScreenshots: decisions.filter(row => row.supersededScreenshot === 'true').length,
    verifiedRecoveries: decisions.filter(row => row.verifiedRecovery === 'true').length,
    focusRecoveries: rows.filter(row => row.focusState === 'restored').length,
    recoveryPulses: decisions.filter(row => row.verifiedRecovery === 'true' &&
      Math.abs(number(row, 'action')) === 1).length,
    decisionIntervalMs: distribution(decisions.map((row, i) =>
      span(number(row, 'decisionAt'), number(decisions[i - 1], 'decisionAt')))),
    holdRequestedMs: distribution(decisions.filter(row => number(row, 'action')).map(row => number(row, 'holdMs'))),
    shortPulseTiming: shortPulseTiming(rows, decisions),
    horizonMs: distribution(decisions.map(row => number(row, 'latencyMs'))),
    tail: {
      decisions: tailDecisions.length,
      frameIntervalMs: distribution(tail.map((row, i) => number(row, 'frameIntervalMs') ??
        span(number(row, 't'), number(tail[i - 1], 't')))),
      captureMs: distribution(tail.map(row => span(number(row, 'captureDoneAt'), number(row, 't')))),
      requested: directions(tailDecisions, 'action'),
      reversalBrakes: tailDecisions.filter(row => row.decisionReason === 'reversal-brake').length,
      dampedPulses: tailDecisions.filter(row => number(row, 'unshapedHoldMs') !== null).length,
      posePeakRad: poseSamples ? round(posePeak) : null,
      poseSpeedPeakRadPerSec: poseSpeedSamples ? round(poseSpeedPeak) : null,
      dangerFrames, neutral, modeSwitches, outwardEpisodes,
      missedOrReacquiredFrames: rows.filter(row => number(row, 't') >= start &&
        (['head-lost', 'scene-unknown', 'reacquired'].includes(row.tracking) ||
         ['lost', 'reacquired'].includes(row.poseTracking))).length,
      reacquiredWithSpeed: tailDecisions.filter(row => row.velocityFallback === 'missing' &&
        Math.abs(number(row, 'speed') ?? 0) > 0).length,
      pulses: inspectPulses(rows, start, lastTrackT)
    }
  };
}

function analyzeCsv(source) {
  const runs = new Map();
  for (const row of parseCsv(source)) {
    if (!row.run || number(row, 't') === null) throw new Error('Every CSV observation needs a round and timestamp');
    if (!runs.has(row.run)) runs.set(row.run, []);
    const rows = runs.get(row.run);
    if (rows.length && number(row, 't') < number(rows.at(-1), 't')) {
      throw new Error('Frame timestamps must be nondecreasing within each round');
    }
    rows.push(row);
  }
  return [...runs].map(([id, rows]) => analyzeRun(id, rows));
}

function report(file, runs) {
  const lines = [
    file,
    '| Run | End | Tracked s | Rows | L/R decisions | Tail L/R pulses | Median DOM hold ms | Pose peak rad | Pose peak rad/s | Danger neutral (cooldown/coast/deadzone/unknown) | Mode switches | Early brakes (run/tail) | Damped pulses (run/tail) | Stream decisions | Median decision interval ms |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'
  ];
  for (const run of runs) {
    const { tail } = run;
    const { left, right } = tail.pulses.directions;
    const reasons = tail.neutral.reasons;
    lines.push('| ' + [
      run.run, run.end, run.trackedSeconds ?? '—', run.rows,
      run.requested.left + '/' + run.requested.right,
      left + right ? left + '/' + right : '—', tail.pulses.domHoldMs.median ?? '—',
      tail.posePeakRad ?? '—', tail.poseSpeedPeakRadPerSec ?? '—',
      tail.neutral.danger + ' (' + [reasons.cooldown, reasons.coast, reasons.deadzone, reasons.unclassified].join('/') + ')',
      tail.modeSwitches, run.reversalBrakes + '/' + tail.reversalBrakes,
      run.dampedPulses + '/' + tail.dampedPulses,
      run.captureSources.stream.n, run.decisionIntervalMs.median ?? '—'
    ].join(' | ') + ' |');
  }
  return lines.join('\n');
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const files = args.filter(arg => arg !== '--json');
  if (!files.length) {
    console.error('Usage: node scripts/analyze-balance.js [--json] <diagnostics.csv> [more.csv ...]');
    process.exitCode = 1;
  } else {
    try {
      const results = files.map(file => ({ file, runs: analyzeCsv(readFileSync(file, 'utf8')) }));
      console.log(args.includes('--json') ? JSON.stringify(results, null, 2) :
        results.map(({ file, runs }) => report(file, runs)).join('\n\n'));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}

module.exports = { analyzeCsv };
