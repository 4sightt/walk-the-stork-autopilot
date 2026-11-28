(() => {
  'use strict';

  const columns = [
    'run', 't', 'mode', 'signal', 'headX', 'headY', 'bodyX', 'bodyY', 'angle', 'reference',
    'pseudoX', 'baselineForecast', 'poseForecast', 'latencyMs', 'action', 'holdMs',
    'event', 'screen', 'stopReason', 'tracking', 'poseTracking', 'headScore', 'poseScore',
    'captureDoneAt', 'decisionAt', 'frameIntervalMs',
    'speed', 'velocityMethod', 'velocityFallback', 'stopping', 'urgent', 'deadzone',
    'requestedAction', 'decisionReason', 'estimatedAcceleration', 'responseSamples',
    'meanSignedResponse', 'observedDeltaV',
    'pulseId', 'pulseDecisionT', 'pulseAction', 'keyDownSentAt', 'keyDownAckAt',
    'keyUpSentAt', 'keyUpAckAt', 'keyDownEventAt', 'keyUpEventAt', 'unshapedHoldMs', 'captureSource',
    'observedAt', 'supersededScreenshot', 'verifiedRecovery', 'sceneCheck', 'timedPulse', 'focusState',
    'runId', 'headRechecked', 'requestedPulseMs', 'domHoldMs'
  ];
  const headColumns = [
    'headScanMs', 'headRejectStage', 'headRejectCounts', 'headLastX', 'headLastY',
    'headAnchorUsed', 'headCandidateX', 'headCandidateY', 'headCandidateShift', 'headBodyCheck'
  ];

  function encode(value) {
    if (value == null || (typeof value === 'number' && !Number.isFinite(value))) return '';
    const text = String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
  }

  function csv(rows) {
    const exported = rows.some(row => Object.hasOwn(row, 'headScanMs')) ? [...columns, ...headColumns] : columns;
    return '\ufeff' + [exported.join(','), ...rows.map(row =>
      exported.map(key => encode(row[key])).join(',')
    )].join('\r\n') + '\r\n';
  }

  function decisionFields(decision) {
    return {
      latencyMs: decision.latencyMs,
      action: decision.action,
      holdMs: decision.holdMs,
      unshapedHoldMs: decision.unshapedHoldMs,
      speed: decision.speed,
      velocityMethod: decision.velocityMethod,
      velocityFallback: decision.velocityFallback,
      stopping: decision.stopping,
      urgent: decision.urgent,
      deadzone: decision.deadzone,
      requestedAction: decision.requestedAction,
      decisionReason: decision.crossingBrake ? 'crossing-brake' : decision.reversalBrake ? 'reversal-brake'
        : decision.cooldown ? 'cooldown' : decision.coast ? 'coast'
        : decision.action ? 'correction' : 'deadzone',
      estimatedAcceleration: decision.estimatedAcceleration,
      responseSamples: decision.responseSamples,
      meanSignedResponse: decision.meanSignedResponse,
      observedDeltaV: decision.observedDeltaV
    };
  }

  function pulseFields(input, events) {
    if (!input?.id) return {};
    // An event only counts if it matches the armed frame and was observed
    // between the send and acknowledgement on the same clock (ms epoch).
    function matchedAt(time, sent, ack) {
      if (events?.t !== input.decisionT ||
          ![time, sent, ack].every(Number.isFinite) || time < sent - 2 || time > ack + 2) {
        return undefined;
      }
      return time;
    }
    return {
      pulseId: input.id,
      pulseDecisionT: input.decisionT,
      pulseAction: input.action,
      keyDownSentAt: input.keyDownAt,
      keyDownAckAt: input.keyDownAckAt,
      keyUpSentAt: input.keyUpSentAt,
      keyUpAckAt: input.keyUpAt,
      keyDownEventAt: matchedAt(events?.down, input.keyDownAt, input.keyDownAckAt),
      keyUpEventAt: matchedAt(events?.up, input.keyUpSentAt, input.keyUpAt),
      requestedPulseMs: Number.isFinite(input.requestedMs) ? input.requestedMs : undefined,
      domHoldMs: Number.isFinite(events?.down) && Number.isFinite(events?.up) &&
        events.up >= events.down ? events.up - events.down : undefined
    };
  }

  globalThis.__storkAutopilotDiagnostics = { csv, decisionFields, pulseFields };
})();
