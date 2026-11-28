// WAFlash balance policies. The 0.3 baseline is retained byte-for-byte in
// createBaseline() for fair comparisons. Predictive values are hypotheses:
// no live distance superiority is claimed until controlled runs exist.
(() => {
  'use strict';
  const neutralX = 0.54;
  const clamp = (x,min,max) => Math.max(min, Math.min(max, x));
  const sign = x => x > 0 ? 1 : x < 0 ? -1 : 0;

  function createBaseline() {
    let last;
    let speed = 0;

    function step(head, capturedAt) {
      const seconds = last ? (capturedAt - last.time) / 1000 : 0;
      if (seconds >= 0.025 && seconds <= 0.20) {
        const measured = (head.x - last.x) / seconds;
        speed = speed * 0.38 + measured * 0.62;
      } else {
        speed = 0;
      }
      last = { x: head.x, time: capturedAt };

      const projected = head.x - neutralX + speed * 0.125;
      const magnitude = Math.abs(projected);
      const action = magnitude > 0.024 ? -Math.sign(projected) : 0;
      const holdMs = action ? Math.min(58, Math.round(17 + magnitude * 230)) : 0;
      return { action, holdMs, speed, projected };
    }
    return { step };
  }

  // Conservative candidate: add braking distance, hysteresis, and reversal
  // suppression. Never substitute a fixed derivative for an invalid interval.
  // Only head x is observed; actual angular velocity is not measured.
  function createPredictive() {
    let last = null, speed = 0, lastAction = 0, lastActionAt = -Infinity;
    let suppressed = 0, coasts = 0, decisions = 0;

    function step(head, capturedAt, observationGap = false) {
      if (!Number.isFinite(head?.x) || !Number.isFinite(capturedAt) ||
          head.x < 0 || head.x > 1) throw new Error('Invalid head observation');

      const dtMs = last ? capturedAt - last.time : null;
      let velocityValid = false;
      if (last && !observationGap && dtMs >= 35 && dtMs <= 240 &&
          Math.abs(head.x - last.x) <= 0.09) {
        const measured = clamp((head.x - last.x) / (dtMs / 1000), -1.2, 1.2);
        speed = speed * 0.52 + measured * 0.48;
        velocityValid = true;
      } else {
        // Fail closed when time/geometry is discontinuous; resume from a new sample.
        speed = 0;
      }
      last = { x: head.x, time: capturedAt };

      const error = head.x - neutralX;
      const stopping = sign(speed) * Math.min((speed * speed) / (2 * 1.25), 0.075);
      const projected = error + speed * 0.115 + stopping;
      const urgent = Math.abs(error) > 0.17 || Math.abs(projected) > 0.18;
      const deadzone = 0.028;
      let action = Math.abs(projected) > deadzone ? -sign(projected) : 0;
      let coast = false, flipSuppressed = false;

      // If the head is returning quickly and the forecast nears center, let
      // the previous pulse settle before adding counter-input.
      if (!urgent && sign(error) && sign(speed) === -sign(error) &&
          Math.abs(speed) > 0.10 && Math.abs(error) < 0.12 &&
          Math.abs(projected) < 0.065) {
        action = 0;
        coast = true;
        coasts++;
      }
      // Do not oscillate immediately between opposite keys unless the bird
      // is visibly far off-center; these thresholds are not yet fitted.
      if (action && lastAction && action !== lastAction &&
          capturedAt - lastActionAt < 190 && !urgent &&
          Math.abs(projected) < 0.11) {
        action = 0;
        flipSuppressed = true;
        suppressed++;
      }
      const holdMs = action ? Math.round(clamp(16 + Math.abs(projected) * 205, 16, 62)) : 0;
      if (action) {
        lastAction = action;
        lastActionAt = capturedAt;
      }
      decisions++;
      return {
        action, holdMs, speed, projected, error, stopping,
        deadzone, dtMs, velocityValid, coast, flipSuppressed,
        flipsAvoided: suppressed, coastDecisions: coasts, decisions
      };
    }
    return { step };
  }

  // Fixed 20-run ABBA-style assignment: A5 / B5 / B5 / A5.
  function assignedMode(index) {
    if (!Number.isInteger(index) || index < 0 || index >= 20)
      throw new Error('ABBA index must be within 0..19');
    return index < 5 || index >= 15 ? 'baseline' : 'predictive';
  }

  function create(mode = 'baseline') {
    if (mode === 'baseline') return createBaseline();
    if (mode === 'predictive') return createPredictive();
    throw new Error('Unknown controller policy: ' + mode);
  }

  globalThis.__storkAutopilotCore = { create, assignedMode, modes: ['baseline', 'predictive'] };
})();