# Walk the Stork Autopilot

A Chrome extension for the **[Walk the Stork game on WAFlash](https://waflash.org/2825)**. It reads the game canvas from screenshots and uses the arrow keys to balance the stork. It can start the game, retry after game over, and continue until stopped.

## Install

1. Download this repository using **Code → Download ZIP** and extract it.
2. Open `chrome://extensions` in desktop Google Chrome.
3. Enable **Developer mode**.
4. Select **Load unpacked** and choose the extracted folder containing `manifest.json`.
5. Open [the game](https://waflash.org/2825) and reload the page.

To update an unpacked installation, replace its files, click **Reload** on its card in `chrome://extensions`, then reload the game tab.

## Use

1. Open [Walk the Stork on WAFlash](https://waflash.org/2825) and wait for the extension panel.
2. Choose **균형 정책** before starting:
   - **예측·제동 후보** (default): an experimental controller using speed prediction, approximate braking, coasting and short reversal suppression. This has **not** been shown to reach farther than the baseline in live play.
   - **기준 0.3**: the unchanged 0.3 balance formula for comparison.
   - **A/B 20회 자동 비교**: select **연속 자동 주행** to run A (baseline) five times, B (candidate) ten times, and A another five times. The extension stops after the twentieth completed run.
3. Press **한 판 자동 시작** or **연속 자동 주행**. The extension handles the WAFlash play button, confirmed Space prompts and TRY AGAIN after game over.
4. Press **정지** at any time. Tab switching, invalid screen state or lost input focus also stops the session.
5. Click **주행 요약 CSV** or **프레임 CSV** to export the current page session's local observations. Data is held in memory only and is lost after reloading the page.

### What the data means

- The summaries report observed **duration in seconds**, successful game-over transitions, left/right input counts, reversals, tracking misses and observation cadence.
- **Distance in metres is not automatically measured**; the `metres` column is deliberately empty. Do not interpret duration as an independently verified distance or declare either policy better without actual game scores from comparable runs.
- Frame logs are capped at the latest 24,000 frames to avoid unbounded memory usage. Summary history is capped at 500 runs. The extension never uploads these logs.
- The A/B schedule controls run order, but does not equalize every environmental effect. Record actual end-screen distances separately before making a performance claim.

Keep the game tab active and the canvas visible. Use **진단** to inspect screen state, controller policy, head position, last input and state transitions.

## Tests

Run `node --test` from the repository root. The included tests cover screen classification, tracking, baseline behavior, candidate behavior, A/B assignment, telemetry, input sequencing and stop safety. Offline tests are not a substitute for live gameplay measurement.

## Permissions and privacy

- **debugger**: Chrome's debugging protocol is used only after you explicitly start, to capture the selected game tab and send real keyboard events. Chrome may display its normal debugging warning.
- **Site access** is restricted to `waflash.org`. The controller checks the exact `/2825` game path before starting.
- No external telemetry, remote API, account access or score submission is included. CSV exports happen only on explicit user clicks.
- The game and its artwork are not bundled with this repository. Play it on its host website.

## License

Extension code: [MIT](LICENSE). Third-party game content remains the property of its respective owners.
