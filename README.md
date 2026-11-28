# Walk the Stork Autopilot

A Chrome extension for the **[Walk the Stork game on Waflash](https://waflash.org/2825)**. It observes the visible game screen and sends left/right arrow-key pulses to attempt to balance the bird.

**Browser compatibility is under live-game verification.** This build provides explicit start/stop controls, visual head tracking and automatic stopping when tracking is lost. It is not an unattended player.

## Install

1. Download this repository using **Code → Download ZIP** and extract it.
2. Open `chrome://extensions` in desktop Google Chrome.
3. Enable **Developer mode**.
4. Select **Load unpacked** and choose the extracted folder containing `manifest.json`.
5. Open [the game](https://waflash.org/2825) and reload the page.

The ZIP is just the delivery format; you do not need to install any additional program.

## Use

1. Click the game player and press **Space** to prepare the stork, then press **Space** again to start walking.
2. Once the walking scene is visible, press **자동 제어 시작** in the small bottom-left panel.
3. The extension looks for the outlined round head in screenshots and sends **← / →** to correct balance.
4. Press **정지** at any time. Tracking loss, switching away from the tab or capture errors also stop automatic input.

If the panel cannot find the game area or the head, check that the player is visible, fully loaded and large enough on screen. This version does not automatically choose Flash menu options or restart the game.

## Permissions and privacy

- **debugger**: Chrome's debugging protocol is used only after you explicitly start, to capture the selected game tab and send real keyboard events. Chrome may display its normal debugging warning.
- **Site access** is restricted to `waflash.org`. The controller checks the exact `/2825` game path before starting.
- No external telemetry, remote API, account access or score submission is included.
- The game and its artwork are not bundled with this repository. Play it on its host website.

## License

Extension code: [MIT](LICENSE). Third-party game content remains the property of its respective owners.
