'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { analyzeCsv } = require('../scripts/analyze-balance.js');

const scope = {};
vm.runInNewContext(readFileSync(path.join(__dirname, '..', 'diagnostics.js'), 'utf8'), scope);
const { csv, pulseFields } = scope.__storkAutopilotDiagnostics;

test('legacy rows keep requested input separate from delivery and leave the end unconfirmed', () => {
  const [run] = analyzeCsv('\ufeffrun,t,mode,signal,headX,angle,reference,action,holdMs\r\n' +
    '1,1000,pose,head,0.54,,,0,0\r\n' +
    '1,1100,pose,pose,0.54,1.1,0.6,-1,47\r\n');
  assert.equal(run.end, 'unconfirmed');
  assert.equal(run.trackedSeconds, 0.1);
  assert.deepEqual(run.requested, { left: 1, right: 0 });
  assert.equal(run.holdRequestedMs.max, 47);
  assert.deepEqual(run.shortPulseTiming, {});
  assert.equal(run.tail.pulses.domHoldMs.n, 0);
  assert.equal(run.tail.pulses.oppositeSwingEvents.length, 0);
});

test('analyzer distinguishes suppressed outward motion, later delivery, a swing and the end screen', () => {
  const row = (t, angle, action, fields = {}) => ({
    run: 1, t, mode: 'pose', signal: 'pose', angle, reference: 0, action,
    event: 'frame', tracking: 'tracked', ...fields
  });
  const rows = [
    row(1000, 0.40, 0, { event: 'run-start' }),
    row(1100, 0.50, 0, { decisionReason: 'cooldown', requestedAction: -1 }),
    row(1200, 0.55, -1, { decisionAt: 1220, holdMs: 35 }),
    row(1300, -0.49, 1, {
      pulseId: 1, pulseDecisionT: 1200, pulseAction: -1, keyDownSentAt: 1222,
      keyDownAckAt: 1224, keyDownEventAt: 1223, keyUpEventAt: 1262, keyUpAckAt: 1263
    }),
    { run: 1, t: 1600, event: 'game-over' },
    { run: 2, t: 1700, event: 'session-stop', stopReason: 'user, "stop"\r\nrequested' }
  ];
  const [finished, stopped] = analyzeCsv(csv(rows));
  const { tail } = finished;
  assert.equal(finished.lastDecisionToEndMs, 300);
  assert.equal(tail.neutral.reasons.cooldown, 1);
  assert.deepEqual(tail.neutral.suppressed, { cooldown: 1, coast: 0 });
  assert.equal(tail.neutral.outward, 1);
  assert.equal(tail.outwardEpisodes[0].correctionDecisionMs, 100);
  assert.equal(tail.outwardEpisodes[0].correctionDownMs, 123);
  assert.equal(tail.pulses.domHoldMs.median, 39);
  assert.equal(finished.shortPulseTiming[35].deliveredMs.median, 39);
  assert.equal(finished.shortPulseTiming[35].errorMs.median, 4);
  assert.equal(tail.pulses.domDownToObservationMs.median, 77);
  assert.equal(tail.pulses.motion.pose.withPulse, 1);
  assert.equal(tail.pulses.oppositeSwingEvents.length, 1);
  assert.equal(stopped.stopReason, 'user, "stop"\r\nrequested');
});

test('key events outside the active decision and dispatch interval stay unobserved', () => {
  const input = { id: 1, decisionT: 1010, action: 1, keyDownAt: 1016,
    keyDownAckAt: 1021, keyUpSentAt: 1052, keyUpAt: 1056 };
  assert.equal(pulseFields(input, { t: 1010, down: 1019, up: 1070 }).keyDownEventAt, 1019);
  assert.equal(pulseFields(input, { t: 1010, down: 1019, up: 1070 }).keyUpEventAt, undefined);
  assert.equal(pulseFields(input, { t: 1009, down: 1019, up: 1053 }).keyDownEventAt, undefined);
});
