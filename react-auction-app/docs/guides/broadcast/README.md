# Broadcast and OBS Guide

Use the OBS tools from **Admin → Streaming** or the scoring links for the active sport. Configure and test the broadcast before going live.

## Connect OBS Studio

1. Install and start OBS Studio on the broadcast computer.
2. In the app's Streaming settings, enter the OBS WebSocket address and password configured in OBS. Keep the password private.
3. Connect and confirm the connection status is healthy.
4. Select or create the intended scene and verify that the correct overlay source is visible.
5. Check browser-source dimensions, transparency, and audio/video routing before the broadcast.

## Go live and score

Open the control dock for the active match. Confirm the selected match and scene, then use the dock's live/replay actions. Keep the scoring page and overlay on the same match. Monitor connection state and return to the live scene after any replay action.

## Replay, highlights, and Super Movements

Replay and highlight capture are optional. Enable them only after confirming the OBS replay buffer and recording path work on the host computer. Use a short test capture before the event.

The Super Movements helper is an OBS-host script. [Download the helper](/assets/obs-super-movements.py), then in OBS open **Tools → Scripts → Python Settings** and select a Python version compatible with the installed OBS release. Add the downloaded script under **Tools → Scripts**. The app can control OBS sources, but cannot install scripts or access OBS-local files remotely. Verify the `Super Movements` folder and playlist behavior locally.

### Player and innings highlight workflow

1. In **Scoring Admin → OBS WS → Replay Buffer & Automatic Replay → Advanced highlights and over breaks**, enable automatic highlights. Configure star runs/boundaries, highlight scene, over-break scene/mode, return-live timer, and scoreboard animation. Save settings and run **Match Setup**. The dock's Advanced panel also persists these settings.
2. Reload the downloaded Python helper after updating the app. Python 3.9+ compatible with your OBS installation is required. Keep one directly connected OBS Control Dock open on the correct tenant/match. Let Replay Buffer fill for at least five seconds before scoring. Capture is independent of slow-motion replay buttons.
3. Each manually scored boundary/wicket queues one capture. On wicket entry, mark **Brilliant catch** for caught/caught-and-bowled dismissals or **Brilliant fielding**. For a non-wicket fielding moment, use **Mark brilliant fielding now**, entering the fielder ID and name immediately after the action.
4. Under **Normal-speed highlights**, select innings and player/team/best-catches/best-fielding playlist, then **Play highlights** from scorer or dock. Player selectors include the chosen innings' batsmen; qualifying players are labelled Star when either configured threshold is reached. Operators may select any player without reaching a threshold.
5. The helper plays the middle five seconds of each clip at 100% speed in `Cricket - Highlights` (or your configured dedicated scene), with captured player/bowling/fielding stats, and returns to the configured Live scene after the playlist. Keep it separate from the legacy `Match Highlights` VLC scene to prevent simultaneous playback. Clips shorter than five seconds or missing media produce an explicit error. Go Live cancels playback; the helper does not override an operator-selected scene.

Files remain on the OBS host under `Highlight Library/<tenant namespace>/<match>/`. Player boundary folders include sanitized player names and identity suffixes to prevent name collisions; wickets, Best Catches and Best Fielding have separate folders. An atomically written manifest records innings, teams, player and delivery IDs. Original recordings are not trimmed or slowed. Best-catch/fielding folders use local hard links to avoid duplicating large recordings. Back up the library with its manifest; confirm free disk space and write permissions before the match.

Team batting includes boundaries, wickets and run outs; team bowling includes wickets, run outs and tagged fielding. Selection is operator-triggered rather than an automatic interruption of live play. First-innings highlights remain selectable during/after the second innings. Undone deliveries are excluded from future playlist selections, but their local files are retained for operator review.

**Over breaks:** Off disables automatic switching. Timer mode switches to `InBetweenOver` after a completed over and returns after the configured X seconds (or sooner if another delivery arrives). Next-delivery mode returns on the next scored delivery, including wides/no-balls. Manual mode uses the scorer/dock **InBetweenOver** button and Go Live. Automatic breaks skip completed innings and never replace DRS/highlight/non-live scenes. The existing innings-break scene configuration controls the first-innings break separately.

**Production acceptance checks:** Score a four, six, caught wicket flagged brilliant, run out, and non-wicket fielding moment; verify dock save confirmations and exact local files. Test player and first-innings batting/bowling playlists, stats, normal speed, the middle-five-second window, completion and Go Live cancellation. Test both automatic over-break modes, manual mode, a final over and DRS protection. Test disk/write failures and reconnects before broadcasting.

Only manual ball-by-ball scoring currently creates automatic tagged capture events; externally imported scorecards do not contain reliable event timing for capture. Do not score old deliveries to recreate missing video. A failed/expired capture cannot recover action already lost from Replay Buffer. If the dock disconnects during capture, inspect the helper status/files and restore the connection before continuing. Runtime playback failures appear in the dock, hidden `Cricket Super Movements Control` source and OBS script log; relay success confirms playlist start, not its full completion.

## Troubleshooting

- **OBS disconnected:** Check OBS is open, the WebSocket server is enabled, and host, port, and password match.
- **Overlay is blank:** Confirm the overlay URL uses the correct tenant and match, then refresh the browser source.
- **Replay does not return to live:** Use the control dock's return-to-live action and confirm the live scene is selected.
- **Capture file is missing:** Check the OBS replay buffer, recording directory, and host script status. The web app cannot repair a local OBS path.
- Never paste OBS passwords into a public document or share them with viewers.