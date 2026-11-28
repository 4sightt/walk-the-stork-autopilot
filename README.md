# Walk the Stork Autopilot

A Chrome extension for the **[Walk the Stork game on WAFlash](https://waflash.org/2825)**. It reads the game canvas from screenshots and uses the arrow keys to balance the stork. It can start the game, retry after game over, and continue until stopped.

## Install

1. Download this repository using **Code → Download ZIP** and extract it.
2. Open `chrome://extensions` in desktop Google Chrome.
3. Enable **Developer mode**.
4. Select **Load unpacked** and choose the extracted folder containing `manifest.json`.
5. Open [the game](https://waflash.org/2825) and reload the page.

To update an unpacked installation, keep its registered folder, click **Reload** on its card in `chrome://extensions` after updating the files, then reload the game tab. Version **0.4.8** uses `crossing-stream-wait` by default. Opening the game in ordinary Chrome is sufficient after installation.

## Use

1. Open [Walk the Stork on WAFlash](https://waflash.org/2825) and wait for the extension panel.
2. Click **한 판 자동 시작** for a single attempt, or **연속 자동 주행** to keep restarting after each confirmed end screen.
3. The extension handles the WAFlash play button and the game's Space prompts as they appear. After **TRY AGAIN**, it waits for the ready screen before starting the next walk.
4. Click **정지** at any time. **판 기록 · 거리 입력** shows the final screen and the highest verified distance in this Chrome profile. Experimental modes and optional diagnostics are under **고급 설정 · 진단**. A newly loaded game tab starts in **스트림 대기** with the diagnostic checkboxes off.

Keep the game tab active and the canvas in view. If the panel reports that the game area is partly outside the viewport, scroll to it or zoom out. Switching tabs stops the session. An ambiguous screen or lost track suspends input, and the extension stops if it cannot confirm a valid transition.

## Balance policy

This build uses the established fixed controller formulas with a WAFlash-specific visual target: **gain 8, damping 1.1, target center 0.54, input inversion off**. The controller includes velocity estimation, braking-distance prediction, input-response attribution, short reversal suppression and neutral coasting. The game screen coordinates are normalized before they enter the policy.

The horizontal target comes from the game's ready pose. Head position and torso angle both enter the controller in normalized coordinates. Automated start and retry work independently of the selected balance strategy.

## WAFlash prediction horizon experiment (0.3.5)

The head-position and torso-angle options both use the established fixed balance controller. For WAFlash, the predictor now adds a **bounded 100 ms** to its expected response horizon (up to a total forecast limit of **300 ms**). This is the *only intended control-policy adjustment* versus 0.3.4; the center, gain, damping, reversal suppression, body tracking, restart and safe stop remain unchanged. The compensation can be disabled in code by setting `latencyCompensationMs: 0`, which restores the previous controller decision path.

This value is a provisional hypothesis based on correlations between key pulses and subsequent sprite motion in session diagnostics, **not a causal estimate of actual keyboard latency**. A longer forecast can also reduce distance. Check the new `latencyMs` diagnostic/CSV field, and compare actual in-game metres over a small number of comparable runs before claiming a gain. Do not treat observation duration as distance.

## Experimental torso-relative tracking

The torso tracker estimates the bird's torso as an enclosed light region below its verified round head. It calculates the head-to-body angle and establishes an initial pose reference from six consecutive accepted observations. The resulting angle deviation is converted to a normalized input for the **same fixed balance controller**, including its braking and reversal logic. Once a run is calibrated, its neutral angle stays fixed across transient detection losses and timestamp gaps and is cleared when the next run starts. If the torso cannot be verified, the controller uses the original head-position input. To use only that input, select **기존 머리 위치** under **고급 설정 · 진단** before starting.

Body tracking and fallback have been exercised on the live WAFlash page. The torso mode remains experimental and measured distance is needed to compare balance performance between modes.

## Experimental long-distance strategy

Select **장거리 · 선제 제동 (시험)** before starting a session. This option uses the torso tracker and the existing head fallback. When a recent torso observation shows fast motion and the forecast stopping point is beyond about 0.45 rad of lean, it can answer an otherwise suppressed reversal with a short brake in the opposite direction. The requested brake is capped at 32 ms. The usual controller covers other decisions and tracking gaps.

The CSV marks interventions as `reversal-brake`. Use the actual distance on the game-over screen when comparing this option with **머리·몸통 기울기 (시험)**.

**장거리 · 중심 감쇠 (시험)** adds pulse shaping to the early-braking strategy. When the torso is close to upright and moving quickly, the controller uses the measured speed to shorten a pulse that opposes that motion. It keeps the usual pulse for a large lean or a gap in torso tracking. The CSV records the original requested duration in `unshapedHoldMs` when damping changes the pulse. Compare actual game-over distance with **장거리 · 선제 제동 (시험)** to evaluate this option.

**장거리 · 실시간 관측 (시험)** runs the center-damping controller on fresh frames from Chrome's [DevTools screencast](https://chromedevtools.github.io/devtools-protocol/tot/Page/#method-startScreencast) during each walk. Frames must match the viewport and follow the last key release. The extension takes a regular screenshot when a fresh frame is unavailable, and during the start and retry screens.

**장거리 · 관측 보정 (시험)** uses the same controller. It starts a fallback screenshot after a short wait for a fresh stream frame. An eligible frame can reach the controller while the screenshot is still in flight. The extension limits screenshot work to one request at a time. For a screenshot used in play, the midpoint of the request and reply estimates the observation time for velocity calculations. The streaming modes confirm an initial game-over detection with a regular screenshot before retrying.

**장거리 · 추적 복귀 (시험)** adds early recovery to capture alignment. After one missed head observation, it can resume as soon as the head and torso both match the last verified walking pose within 220 ms. The first correction uses the current pose and can request at most 32 ms of input. The next valid observation can estimate velocity again from the new pair. Other losses use the ordinary tracking wait.

During a walk, the streaming modes switch to regular screenshots after an unclassified screen or 250 ms without a verified head. They resume streaming after the walking screen and head are recognized. Continuous mode still requires two consecutive game-over observations before clicking **TRY AGAIN**. An unresolved screen or lost track can still trigger a safety stop.

In continuous streaming modes, a foreground game can regain keyboard focus once per round if the page itself holds focus during a verified walk. Control waits for fresh frames after recovery. A focus move by the player, a focused control elsewhere on the page, or an inactive window can trigger a safety stop.

**장거리 · 펄스 보정 (시험)** adds a release deadline to the tracking-recovery mode. For arrow pulses of up to 35 ms, it anchors the target to the key-down dispatch and sets an early timer, then waits for the remaining time. This targets excess hold time from command acknowledgement and timer delays. Use the paired browser key events and the game's result screen to compare it with **장거리 · 추적 복귀 (시험)**.

**장거리 · 급반전 제동 (시험)** adds an exception to reversal cooldown. When consecutive verified poses cross neutral in 65–120 ms, the torso must stay close to its prior position and the head must move sideways in the same direction as the crossing. If a velocity jump would otherwise suppress a correction against that motion, this mode requests up to 24 ms of braking. The CSV marks it as `crossing-brake` and the JSON report counts it per round.

**급반전 제동 · 긴 펄스 보정 (시험)** applies the same release deadline to directional pulses above 35 ms. Use **장거리 · 급반전 제동 (시험)** as the comparison mode. Both modes use the same observations and request the same directions and durations on identical inputs. Record game-over metres, then use the frame CSV to check whether the browser delivered long pulses closer to their requested duration.

**스트림 대기 (기본)** gives an aligned stream up to 35 ms to supply a fresh frame before requesting a fallback screenshot, compared with 12 ms in **급반전 제동 · 긴 펄스 보정 (시험)**. Immediate scene checks still use screenshots.

## Automatic run batches and records (v0.4.8)

The normal Chrome panel now includes **판별 결과 자동 저장** (on by default),
**연속 주행 판수** (1–100, default 10), and an optional **종료 화면도 저장** switch.
A continuous session stops after exactly the selected number of **confirmed game overs**;
tab/focus/scene failures retain the existing safety stop. The single-run button still stops after one.

For each saved round, the extension keeps compact control statistics (tracking losses,
reacquisitions, the representative first-rejection stage for each missed head,
reversal suppression, timing percentiles, pulse overshoots, and a bounded
12-decision tail) in `chrome.storage.local`. It also retains counts of window
blur/focus, hidden-document changes, Chrome tab/window changes, and unexpected
debugger detach, plus a bounded eight-event focus timeline for each round.
These summaries are recorded automatically when **판별 결과 자동 저장** is enabled;
the optional detailed frame CSV and focus JSON exports remain troubleshooting tools.
No extra screen captures or continuous high-frequency focus polling are required. Full frame streams and videos are never
automatically archived. Up to 2,000 records and up to 4 MiB of score crops are permitted;
if the crop quota is reached, the summary is retained but the crop is omitted. No existing
record is silently deleted. Export the complete history with **판 기록 CSV 내보내기**.

On a confirmed game-over screen, a conservative local pixel recognizer attempts to read
the distance twice from separate frames. Only an identical, unambiguous reading is
marked `auto_verified`. If unreadable, it stores an **unverified** result and, subject
to the crop budget, the score image so the operator can correct it manually.
Existing `manual_verified` scores are preserved. Pixel score recognition has synthetic
regression coverage but **must be calibrated against real WAFlash result images** before
relying on its success rate; it intentionally prefers an unknown score to a fabricated one.
The original v0.9.1 balance equations, capture scheduling and safety gates are unchanged.
Automatic saving can be disabled for disposable runs, leaving older records untouched.
Settings survive Chrome page reloads. The saved score is local only.

## Record distances

Each observed walk has its own record. Confirmed game overs are saved before an automatic retry. Use **판 기록 · 거리 입력** after a session to select a round. For a confirmed game over, check the saved crop of the result screen and enter the displayed metres. When the evidence is unclear, leave the value blank. For an early stop, enter a partial distance only if you saw it on that attempt's game screen.

**판 기록 CSV 내보내기** exports the local history with the extension and controller versions, mode, start and end times, outcome, and distance verification status. The cumulative best uses manually verified game-over scores. A browser interruption without an observed end stays marked as interrupted with a blank end time. The `runId` links a result to its rows in the separate frame CSV.

## Diagnose balance failures

In an isolated Chrome test profile, open **진단**, select **다음 한 판 포커스 이벤트 기록**, and start one round yourself. **포커스 이벤트 JSON 내보내기** retrieves the latest recording for that tab. The file includes the planned run ID, a separate round-start marker, a shared Unix epoch clock in milliseconds, worker receipt time and sequence, document focus and visibility, tab/window changes, and the extension's stop and debugger detach signals. It retains the initial event and up to 127 later events. Receipt order can differ from occurrence order. A focus event describes a browser state change and cannot identify the person or process that initiated it.

Select **다음 한 판 머리 미검출 사유 기록** to add opt-in columns to the frame CSV. For each missed head, `headRejectStage` is the first failed gate of the representative candidate that reached the furthest stage. `headRejectCounts` counts each candidate at its first failed gate only. A no-candidate row has no head-sized region to report. `headBodyCheck` describes the separate recheck, if attempted. The previous accepted head is recorded separately from whether it was used as the detector anchor. `headScanMs` includes the detector and any body recheck. The option resets when the single run starts and uses the existing frame buffer.

The **스트림 대기 · 머리 재검증 (시험)** mode is identical to the stream-wait mode except when the ordinary head detector rejects a single near-threshold head candidate. It can recheck that candidate against a fresh, calibrated torso and the current frame's torso shape. The frame CSV marks accepted exceptions in `headRechecked`.

For a single visual investigation, open **진단**, select **다음 한 판 프레임 보존**, and use **한 판 자동 시작**. The option resets at the start. The extension keeps up to 2.5 seconds of already received frames in memory, subject to count and byte limits. It pins the latest velocity jump and head-loss evidence through game-over confirmation. After the run, **보존 프레임 ZIP 내보내기** exports up to 12 game-area PNGs in a ZIP capped at 3 MiB. The crops retain the received pixel resolution. The ZIP includes an index and the exact frame rows, joined by `runId`, `t`, and `event`. Export before leaving the page or starting another round. Frame evidence stays in page memory until export and is independent of the ordinary run history.

Open **진단** to see the head, torso, measured angle, reference angle and active signal. After stopping, select **진단 CSV 내보내기** to download up to 2,400 recent frame and round-event rows. The buffer lives in page memory, so export before starting another session or reloading.

Run `node scripts/analyze-balance.js path/to/diagnostics.csv` to summarize each round. Add `--json` for timing distributions, outward-lean episodes, motion after pulses, opposite swings and suppression counts. The last-five-second window ends at the last decision. A separate field gives the time from that decision to the confirmed game-over screen or session stop. The physical fall can occur between observations.

- `requestedAction` gives the direction before suppression. `decisionReason` identifies a correction, cooldown, coast, deadzone or early reversal brake. The analysis counts suppression of a nonzero request separately. Missing observations keep the corresponding decision fields empty.
- For a screenshot, `t` is the acquisition request time. For a streamed frame, `t` is the frame swap time. `captureDoneAt` records when the frame reaches the extension. The analyzer groups these timings by `captureSource` and reports the decision interval separately. Chrome command send and acknowledgement times are separate from matching trusted key events on the canvas. A blank event time means no unique match. Canvas events establish browser delivery.
- `observedAt` records the midpoint estimate used for a fallback screenshot in capture alignment mode. `supersededScreenshot` marks decisions that used a newer stream frame that arrived while the screenshot was in flight. The JSON report includes the time from the first game-over detection to confirmation.
- `verifiedRecovery` marks the first position-only decision after a verified recovery. The JSON report counts those decisions and how many requested a nonzero pulse.
- `sceneCheck` marks a forced screenshot for an unclassified screen (`unknown`), extended tracking loss (`head-lost`), or a possible end screen (`game-over`). The JSON report counts each reason per round.
- `timedPulse` marks decisions that use the release deadline. The JSON report groups short pulses by requested duration and shows the browser key event duration and its difference from the request.
- `focusState` records a successful canvas recovery or the focus location when a pending arrow was blocked. The JSON report counts recoveries per round.
- The script screens for a 0.45 rad torso deviation or an 0.08 normalized head deviation, and uses outward speed thresholds of 0.40 rad/s and 0.10 normalized widths/s respectively. It reports opposite swings within 500 ms and skips derivatives across tracking gaps. These thresholds flag observations for review. Timing and motion alone cannot attribute a fall to a pulse.
- Earlier exports still work. Missing input clocks, suppression reasons, and round-end events limit what can be inferred from those files.

## Tests

Run `node --test` from the repository root. The tests use synthetic pixels and mocked Chrome messaging for screen classification, tracking, input sequencing, and stop behavior.

## Permissions and privacy

- **debugger**: Chrome's debugging protocol is used only after you explicitly start, to capture the selected game tab and send real keyboard events. Chrome may display its normal debugging warning.
- **storage**: Round outcomes, manually entered scores, and game-over crops are saved in the browser's local extension storage across page reloads. Result CSVs contain score fields and the crop's availability. The image stays in local storage.
- **Site access** is restricted to `waflash.org`. The controller checks the exact `/2825` game path before starting.
- Diagnostics are downloaded locally on request. No external telemetry, remote API, account access or score submission is included.
- The game and its artwork are not bundled with this repository. Play it on its host website.

## License

Extension code: [MIT](LICENSE). Third-party game content remains the property of its respective owners.
