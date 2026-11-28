// ArrowLeft moves the head left in WAFlash, and ArrowRight moves it right.
(() => {
  'use strict';

  // The ready pose puts the head at 54% of the canvas width. The walk scrolls
  // the background while keeping the bird's feet close to the canvas center.
  const neutralX = 0.54;

  function create() {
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

      // Begin braking before the head crosses the upright pose.
      const projected = head.x - neutralX + speed * 0.125;
      const magnitude = Math.abs(projected);
      const action = magnitude > 0.024 ? -Math.sign(projected) : 0;
      const holdMs = action ? Math.min(58, Math.round(17 + magnitude * 230)) : 0;
      return { action, holdMs, speed, projected };
    }

    return { step };
  }

  globalThis.__storkAutopilotCore = { create };
})();
