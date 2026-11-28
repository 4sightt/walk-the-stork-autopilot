# Walk the Stork Autopilot

A Chrome extension for the **[Walk the Stork game on Waflash](https://waflash.org/2825)**. It observes the visible game screen and sends left/right arrow-key pulses to attempt to balance the bird.

**Browser compatibility is under live-game verification.** The extension can press Space to start, click the in-game TRY AGAIN option after a visually confirmed game over, and optionally repeat runs. It stops on ambiguous or failed state transitions.

## Install

1. Download this repository using **Code → Download ZIP** and extract it.
2. Open `chrome://extensions` in desktop Google Chrome.
3. Enable **Developer mode**.
4. Select **Load unpacked** and choose the extracted folder containing `manifest.json`.
5. Open [the game](https://waflash.org/2825) and reload the page.

The ZIP is just the delivery format; you do not need to install any additional program.

## Use

1. Open [Walk the Stork on Waflash](https://waflash.org/2825) and make sure the game has loaded.
2. Click **한 판 자동 시작** for a single attempt, or **연속 자동 주행** to keep restarting after each confirmed end screen.
3. The extension automatically focuses the game and presses **Space** to begin. If the game is showing **TRY AGAIN**, it clicks the upper **TRY AGAIN** option (never QUIT), waits for the end screen to disappear, and presses Space.
4. Once the walking bird's head is detected, the extension sends **← / →** to balance it.
5. Click **정지** whenever you want to stop.

If the game stage cannot be identified, if the end screen does not clear, or if head tracking is lost without a confirmed game over, control stops rather than clicking elsewhere. Switching to another tab also stops it. You can restart manually after a stop.

The repeated-run feature has not yet been verified in a long live session. The extension does not save, upload or submit run scores.

## Permissions and privacy

- **debugger**: Chrome's debugging protocol is used only after you explicitly start, to capture the selected game tab and send real keyboard events. Chrome may display its normal debugging warning.
- **Site access** is restricted to `waflash.org`. The controller checks the exact `/2825` game path before starting.
- No external telemetry, remote API, account access or score submission is included.
- The game and its artwork are not bundled with this repository. Play it on its host website.

## License

Extension code: [MIT](LICENSE). Third-party game content remains the property of its respective owners.
