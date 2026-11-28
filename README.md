# Walk the Stork Autopilot

A Chrome extension that automatically balances the stork in [Walk the Stork on WAFlash](https://waflash.org/2825). It observes the game canvas, sends left/right keyboard inputs, retries after confirmed game over, and records the results of a bounded series of runs.

**Current version: v0.4.10** · **Control policy: Stream Wait + Head Recheck**

## Install

1. Open this repository's **Code → Download ZIP** menu and extract the files.
2. In desktop Chrome, open `chrome://extensions` and enable **Developer mode**.
3. Choose **Load unpacked** and select the folder containing `manifest.json`.
4. Visit [the game](https://waflash.org/2825) and reload the page.

**Updating an existing installation:** Keep the original unpacked extension folder so its extension ID and local records remain the same. Update the files in that folder, click **Reload** on its card in `chrome://extensions`, and then reload the game tab. If using GitHub Desktop, verify **Repository → Show in Explorer** opens the same folder registered in Chrome. Back up any unexported runs before replacing files.

## Use

The panel is intentionally minimal and uses English labels:

| Control | Action |
| --- | --- |
| **Auto-save Results** | Save one compact record for each round |
| **Rounds to Run** | Choose 1–100 rounds; defaults to 10 |
| **Single Run** | Play once and stop |
| **Continuous Run** | Retry until the configured number of confirmed rounds is reached |
| **Stop** | Release inputs and stop safely |
| **Export All Records** | Download the saved run history as one CSV file |

The displayed policy is **Stream Wait + Head Recheck** (`crossing-head-recheck`). The experimental legacy modes remain in source for regression and research, but are not offered in the normal panel.

Keep the game tab visible, active, and fully in view. Switching tabs, losing reliable head tracking, or an ambiguous game screen can end the session as a safety precaution.

## What is recorded?

**Walking duration in seconds** is the main experimental performance metric. It is measured between the first recognized walking frame and the confirmed game-over frame, not from the initial button click. It is an observation-based duration, not an exact physical impact timestamp.

For every saved round, the CSV includes:

- Run ID, session and round number, extension/controller version, policy and completion reason
- Start/end timestamps and walking duration (`durationSec`)
- Tracking failures, head-rejection reasons, reacquisitions and rechecks
- Control timing statistics, pulse overshoots, reversal suppression and velocity anomalies
- Up to 80 recent control decisions around the end of a round and up to 8 relevant focus events

**No distance score OCR, score screenshot, or estimated distance** is collected in this version. Older records retain any historical distance fields for compatibility. The game’s frame capture for posture tracking and game-over verification is still required; it is separate from score-image storage.

## Export and clear safely

1. Run the desired batch. Records are stored in `chrome.storage.local` as each round ends; earlier completed rounds survive a normal tab reload.
2. Click **Export All Records** to download **one CSV** with all currently retained rounds (including any previous batch that has not been cleared).
3. Open the downloaded CSV and verify it is saved and readable.
4. Click **Confirm Download & Clear** and approve the confirmation dialog. Only the exact archived snapshot is removed from local Chrome storage. A newer or edited record is never silently cleared.

Starting a download **does not** delete records. If you are unsure whether the file was saved, keep the local records and export again.

Local run history is capped at 2,000 records. Records are not silently rotated or uploaded to a server. Auto-save can be disabled for a disposable session without changing existing history.

## Controller and safety

The fixed control policy uses gain 8, damping 1.1, normalized target center 0.54 and no input inversion, with velocity estimation, braking prediction, reversal suppression, neutral coasting and a torso-angle signal with head-position fallback. The Stream Wait + Head Recheck capture strategy uses current Chrome screencast frames, a screenshot fallback, and a conservative head/torso confirmation path.

The extension attaches Chrome's debugging protocol **only to the explicitly started visible WAFlash game tab** and releases held keys before it detaches. It does not connect to an external telemetry service.

## Development

Run checks with Node.js 22 or newer:

```sh
node --test
node --check content.js
node --check background.js
node --check run-log.js
```

The GitHub Actions workflow runs the regression suite on pull requests. Experimental controls, previous policy variants and diagnostic helpers are kept in source to support reproducible comparisons without cluttering the everyday UI.

**Research note:** Compare new algorithms by walking duration (medians, distributions and robust failure rates), not by a single best run. Distances may be estimated in later analysis for communication, but are not an input to control or stored as measured distances.

## License and scope

This project is independent of WAFlash and is designed only for `https://waflash.org/2825`. It should be used in a controlled, visible desktop Chrome session.
