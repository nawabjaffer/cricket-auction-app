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

1. In **Scoring Admin → OBS Settings → Replay Buffer & Automatic Replay → Advanced highlights and over breaks**, enable automatic highlights. Configure star runs/boundaries, highlight scene, over-break scene/mode, return-live timer, and scoreboard animation. Save settings and run **Match Setup**. The dock's Advanced panel also persists these settings.
2. Reload the downloaded Python helper after updating the app. Python 3.9+ compatible with your OBS installation is required. Keep one directly connected OBS Control Dock open on the correct tenant/match. Let Replay Buffer fill for at least five seconds before scoring. Capture is independent of slow-motion replay buttons.
3. Each manually scored boundary/wicket queues one capture. On wicket entry, mark **Brilliant catch** for caught/caught-and-bowled dismissals or **Brilliant fielding**. For a non-wicket fielding moment, pick the fielder by name from the bowling side's lineup and choose **Save brilliant fielding** immediately after the action. Choose **Someone else (enter manually)** for a substitute fielder who is not in the lineup.
4. Under **Normal-speed highlights**, select innings and player/team/best-catches/best-fielding playlist, then **Play highlights** from scorer or dock. Players are listed by name for the chosen innings (**All innings** lists both); qualifying players are labelled Star when either configured threshold is reached. Operators may select any player without reaching a threshold. If no batters have been recorded yet, a **Player ID** field appears instead.
5. The helper plays the middle five seconds of each clip at 100% speed in `Cricket - Highlights` (or your configured dedicated scene), with captured player/bowling/fielding stats, and returns to the configured Live scene after the playlist. Keep it separate from the legacy `Match Highlights` VLC scene to prevent simultaneous playback. Clips shorter than five seconds or missing media produce an explicit error. Go Live cancels playback; the helper does not override an operator-selected scene.

Files remain on the OBS host under `Highlight Library/<tenant namespace>/<match>/`. Player boundary folders include sanitized player names and identity suffixes to prevent name collisions; wickets, Best Catches and Best Fielding have separate folders. An atomically written manifest records innings, teams, player and delivery IDs. Original recordings are not trimmed or slowed. Best-catch/fielding folders use local hard links to avoid duplicating large recordings. Back up the library with its manifest; confirm free disk space and write permissions before the match.

Team batting includes boundaries, wickets and run outs; team bowling includes wickets, run outs and tagged fielding. Selection is operator-triggered rather than an automatic interruption of live play. First-innings highlights remain selectable during/after the second innings. Undone deliveries are excluded from future playlist selections, but their local files are retained for operator review.

**Over breaks:** Off disables automatic switching. Timer mode switches to `InBetweenOver` after a completed over and returns after the configured X seconds (or sooner if another delivery arrives). Next-delivery mode returns on the next scored delivery, including wides/no-balls. Manual mode uses the scorer/dock **InBetweenOver** button and Go Live. Automatic breaks skip completed innings and never replace DRS/highlight/non-live scenes. The existing innings-break scene configuration controls the first-innings break separately.

**Production acceptance checks:** Score a four, six, caught wicket flagged brilliant, run out, and non-wicket fielding moment; verify dock save confirmations and exact local files. Test player and first-innings batting/bowling playlists, stats, normal speed, the middle-five-second window, completion and Go Live cancellation. Test both automatic over-break modes, manual mode, a final over and DRS protection. Test disk/write failures and reconnects before broadcasting.

Only manual ball-by-ball scoring currently creates automatic tagged capture events; externally imported scorecards do not contain reliable event timing for capture. Do not score old deliveries to recreate missing video. A failed/expired capture cannot recover action already lost from Replay Buffer. If the dock disconnects during capture, inspect the helper status/files and restore the connection before continuing. Runtime playback failures appear in the dock, hidden `Cricket Super Movements Control` source and OBS script log; relay success confirms playlist start, not its full completion.

## What your highlights package includes

A quick summary of the highlight and replay features available to your tournament. Step-by-step setup follows in the sections below.

| Feature | What it does for your broadcast | Where to use it |
| --- | --- | --- |
| Automatic boundary and wicket clips | Every four, six and wicket scored ball-by-ball is saved from the OBS Replay Buffer, without extra clicks. | Scorer page with a connected Control Dock |
| Player highlight folders | Each player's boundaries are filed in their own folder. When a player reaches your Star threshold, their reel is ready to play. | Scorer or dock → **Normal-speed highlights** |
| Normal-speed replays with stats | Plays the middle five seconds of each clip at real speed with the player's batting, bowling or fielding stats on screen. | Highlight scene in OBS |
| Innings highlights | First-innings batting reels (boundaries, wickets, run outs) and bowling reels (wickets, best fielding, best catches). | Scorer or dock playlists |
| Brilliant catch and fielding marks | Tick **Brilliant catch** or **Brilliant fielding** when entering a wicket, or mark a fielding moment, to save it to the Best Catches or Best Fielding collection. | Scorer wicket entry |
| Over-break scene | Switches to the `InBetweenOver` scene after an over with the scoreboard animation, then returns to live by timer, on the next ball or manually. | Scoring Admin → OBS Settings, or the dock |
| Rain / interruption package | When a match is delayed or abandoned, OBS switches to a dedicated scene and loops the franchise intro, match highlights, best catches and best spells. | Automatic, or **Start interruption highlights** |
| Franchise intros | Each team gets an intro video or an animated logo screen (zoom, spin, pulse or sweep). | Scoring Admin → OBS Settings → franchise intro screens |
| Live score marquee | A scrolling ticker shows the reason for the delay, score, run rate, target and players while highlights play. | Interruption scene |
| Flexible storage | Keep clips on the OBS computer, in your private cloud bucket, or both. Supports Google Cloud Storage and S3-compatible storage (AWS S3, Cloudflare R2, MinIO) at your own endpoint. | Scoring Admin → OBS Settings → Storage |
| Secure API keys | Install cloud keys from the admin page straight onto the OBS computer. Keys are never stored in the browser or the app database. Only a fingerprint is shown. | OBS Settings → **Cloud credentials** |
| Playback modes | **Prefer local**, **Auto-sync** (cloud clips download in the background to a local folder for fast playback) or **Remote only** (OBS streams clips straight from the cloud without storing them). | OBS Settings → Storage → OBS playback |
| Library and retention | Browse clips with their upload status, retry failed uploads and remove old cloud copies after a set number of days. | Scoring Admin → Highlights (library) |

All app-to-OBS settings are in **Scoring Admin → OBS Settings**: connection, scenes, Replay Buffer, advanced highlights and over breaks, and the **Highlights storage, cloud sync and interruption scene** section (storage, cloud endpoint and API keys, playback mode, interruption scene, franchise intros). The **Highlights** tab is the clip library.

Before your first event: connect OBS, load the latest helper script, run **Match Setup**, and do a short test capture. If you use cloud storage, install the API key and complete the **HMS acceptance checks** below.

## Highlights Management System (HMS)

Open **Scoring Admin → OBS Settings → Highlights storage, cloud sync and interruption scene** to configure storage, cloud API keys, OBS playback, the rain/interruption package and franchise intros for the tenant, then choose **Save highlight settings** (saved separately from **Save OBS Settings**). **Scoring Admin → Highlights** shows the clip library with upload status, retry and retention. Settings are saved at `overlayConfig/highlightManagement` and read live by every Control Dock. Developers can find the component map in `docs/architecture/highlights-management-system.html` in the source repository.

- **Storage:** *Local library* keeps clips under `Highlight Library/<tenant>/<match>/` beside the replay folder, or in an absolute **Local library folder** on the OBS computer. *Google Storage* uploads each clip from the OBS computer to the private archive `highlights/<prefix>/<tenant namespace>/<match>/<category>/` (the prefix is always forced under `highlights/`). The Control Dock records progress on the capture (`storage.local` / `storage.cloud`). With local storage off and Google Storage on, the helper stages a host copy and deletes it only after a confirmed upload; playback then streams the cloud copy through a 6-hour signed URL generated on the OBS computer. **Retry cloud uploads** re-queues failed, missing or stuck (over 15 minutes) clips; **Apply cloud retention** asks the OBS helper to delete uploaded copies older than the retention days and marks them *Expired*. Both are under **Cloud maintenance** in the Highlights tab, and retention asks for confirmation first because it cannot be undone.
- **Interruption package:** when the scorer marks a match delayed, postponed or abandoned, the dock automatically switches to the interruption scene (default `Cricket - Interruption Highlights`) and plays the franchise intro followed by the selected playlists (match highlights, best catches, best spells, best fielding) at normal speed, looping until resume. Resume returns to Live only if the interruption scene is still on air. Operators can also use **Start/Stop interruption highlights** on the scorer, dock or Highlights admin page.
- **Franchise intros:** each team can have an https intro video (played by OBS through `Cricket Franchise Intro`) or an animated logo screen (zoom, spin, pulse or sweep) rendered by the `Cricket Interruption Overlay` browser source at `/cricket/scorer/obs-interruption`. The batting side's intro opens the package. Without stored clips, the logo screen and marquee stay on air.
- **Live marquee:** the overlay scrolls the interruption reason, score, run rate, target/required rate, batsmen, bowler, partnership and a custom message from the live score. Reduced-motion hosts show a static list.

### Working in the highlight settings

- **Check before saving:** fields with a problem are outlined and explained beneath the field (for example *Enter a number from 0 to 60.*). **Save highlight settings** stays disabled until there are changes and every field is valid. Press **Enter** in a text or number field to save (in the cloud key fields, **Enter** installs the key instead), or choose **Discard changes** to return to the saved values.
- **Play order:** under **Interruption package**, tick the playlists to include, then use the **Up** and **Down** buttons to set the order in which they play. At least one playlist is required.
- **Unsaved changes are protected:** switching admin tabs with unsaved highlight edits asks whether to discard them or stay and save. Closing or reloading the browser tab shows the browser's leave-page warning.
- **Live updates:** if another admin saves while you are editing, the form loads their version and shows *Settings were updated from another session*. If the settings cannot be loaded, use **Try again**; if live updates stop, use **Reconnect**. Reconnecting keeps your edits unless someone else saved different settings in the meantime.
- **Confirmations:** **Remove from OBS** (cloud credentials) and **Apply cloud retention** ask for confirmation first. While an action runs, the dialog shows its progress and cannot be dismissed accidentally. Dialogs can be used with the keyboard (**Tab**, **Escape** to cancel).
- **Small screens:** the settings, the play-order list and the scorer/dock highlight controls fit narrow screens and tablets without sideways scrolling, and the save bar stays visible while you scroll.

Run **Match Setup** after enabling automatic highlights to create the interruption scene, intro media source, stats text and browser overlay. Reload `obs-super-movements.py` in OBS after updating it.

### Cloud storage and API keys (one-time, per OBS computer)

The highlight archive is private. Browsers can neither read nor write `highlights/**` (enforced by the project's Firebase Storage rules); only the OBS helper can, using credentials that are stored only on the OBS computer.

In **Scoring Admin → OBS Settings → Highlights storage, cloud sync and interruption scene → Storage** choose the **Storage location**: *Local only*, *Local library + cloud archive*, or *Cloud only* (the host copy is deleted after a confirmed upload). For cloud storage, also set:

| Setting | Notes |
| --- | --- |
| Credential type | **Google service account (JSON key)**, or **API access key + secret** for S3-compatible storage (Google Storage HMAC keys, AWS S3, Cloudflare R2, MinIO), signed with AWS SigV4. |
| Cloud endpoint | Any `https://host[:port][/path]` URL. Presets: `https://storage.googleapis.com`, `https://s3.<region>.amazonaws.com`, `https://<account>.r2.cloudflarestorage.com`. `http://`, embedded credentials, query strings and fragments are rejected. Requests use path-style URLs (`<endpoint>/<bucket>/<object>`). |
| Bucket, region | Region is used for SigV4 only (`auto` for Google Storage and R2). |
| OBS credential profile | Label of the stored credential, for example one per OBS computer. It is not a key. |

1. **Create the credential.** For Google, create a service account (for example `obs-highlights`) with **Storage Object Admin** on the bucket, ideally limited by an IAM condition to `projects/_/buckets/<bucket>/objects/highlights/`, and download a JSON key. For S3-compatible storage, create an access key limited to the bucket (Google Storage: *Settings → Interoperability → HMAC key* for that service account).
2. **Install the helper dependencies** into the Python that OBS uses: `pip install google-auth requests certifi`. HMAC keys need only the standard library.
3. **Install the key from the admin page.** Open Scoring Admin **on the OBS computer**, connect **OBS Settings → Connection** to `localhost` (or use a trusted `wss://` endpoint), then under **Cloud credentials (API keys)** upload the JSON key file (or choose **Paste the JSON key instead**), or enter the access key ID and secret, and choose **Install on OBS computer**. Save the highlight settings afterwards.
   - The key travels only over the OBS WebSocket. Over plain `ws://` on a LAN the button is disabled, because the traffic could be read on the network.
   - The helper validates the key, writes it to `<OBS config>/cricket-hms/credentials/<profile>.json` (owner-only `0600`, folder `0700`), and removes it from the control source on its next tick (about 100 ms). OBS config is `~/Library/Application Support/obs-studio` on macOS, `%APPDATA%\obs-studio` on Windows and `~/.config/obs-studio` on Linux. Set `CRICKET_HMS_CREDENTIAL_DIR` to use another folder.
   - The admin page then shows only the status: type, service-account email or masked access key, endpoint, bucket, profile and a 16-character fingerprint. Secrets are never saved in the browser, the database, Firebase Storage or OBS scene settings.
   - **Remove from OBS** (after you confirm) deletes the stored file and falls back to the OBS script properties.
4. **Alternative (Google only):** in **OBS → Tools → Scripts → obs-super-movements.py**, set the bucket, credential profile and service-account JSON key path. Credentials installed from the admin page take precedence while they exist.
5. Deploy the rules once per project: `npm run deploy:rules` (validates `highlightCaptures/*/storage`) and `npm run deploy:storage-rules` (denies client access to `highlights/**` and keeps every other path's existing access). `npm run deploy:all` now deploys both rule files as well.

How it works: with a service account, the helper uploads with an OAuth access token through the Cloud Storage JSON API at the configured endpoint; with an access key, it sends SigV4-signed `PUT`/`DELETE` requests. Playback and auto-sync use short-lived signed GET URLs (V4 for Google, SigV4 presigned for S3-compatible). Uploads retry 5xx/429 responses. It publishes per-capture upload events (`queued`, `uploading`, `uploaded`, `error`, `expired`) in its control source, and the Control Dock applies them to the database in order (sequence-guarded transactions). The helper never writes to the database. If the key is missing or invalid, or the bucket, endpoint, credential type or profile differs from the admin settings, uploads stay local, the capture shows the error and the dock reports it once.

### OBS playback modes

| Mode | What OBS plays |
| --- | --- |
| Local only (cloud storage off) | The original file in the local highlight library. |
| Prefer local recording | The local file when present, otherwise a signed network stream. This preserves existing settings. |
| Auto-sync to OBS library | With the connected dock on the selected match, a background worker downloads missing uploaded clips in chunks to `Cloud Cache` under the tenant/match library. OBS uses the original file or complete cache copy first and streams when neither is ready. Partial downloads are not playable. Check the OBS script log for download errors. Allow enough free space for the selected match. |
| Remote only | OBS Media Source opens the signed HTTPS URL and fetches media as needed using its network buffering and HTTP range seeking. No highlight cache is populated and existing local copies are ignored, not erased. New captures still need an OBS Replay Buffer staging file until upload is confirmed. |

Reload the latest helper on each OBS computer before enabling auto-sync or remote-only. The local library path is relative to the OBS computer, not the computer opening the admin page. For remote-only replay, prefer fast-start MP4 and test seeking to the middle of clips on the broadcast connection before going live.

**HMS acceptance checks:**
- **Uploads:** enable cloud storage, score a boundary and a brilliant catch, and confirm both show *Uploaded* in the Highlights library. Disable local storage and confirm the host copy is deleted after upload and the clip still plays from the signed URL.
- **Admin credentials:** on the OBS computer, install a key from the admin page and confirm the fingerprint appears, `<OBS config>/cricket-hms/credentials/<profile>.json` is owner-only, and the *Cricket Super Movements Control* text never contains the key. From another computer over `ws://`, confirm the install button is disabled. Test an HMAC key against a non-Google endpoint (for example R2 or MinIO) if you use one.
- **Missing credentials:** choose **Remove from OBS** (and clear the script key path) and confirm captures show the "authorization is not configured" error while the local copy is kept. Restore it and use **Retry cloud uploads**.
- **Access control:** confirm an anonymous request to `https://firebasestorage.googleapis.com/v0/b/<bucket>/o/highlights%2F...` is denied.
- **Auto-sync:** select a match on a second OBS host with an empty library and confirm uploaded clips appear in `Cloud Cache`. After sync, disconnect that host from the internet and play a cached clip from an already loaded playlist.
- **Remote only:** select the mode, queue a playlist that includes an uploaded clip with an existing local copy, and confirm the OBS Media Source receives a network input and can seek to the middle segment without adding a cache file.
- **Interruption package:** mark the match delayed and confirm the scene switch, franchise intro, clips at normal speed, best catches/spells, marquee and looping. Resume and confirm the return to Live.
- **Intro edge cases:** test an intro video URL, an invalid URL and a match with no clips.

## Troubleshooting

- **OBS disconnected:** Check OBS is open, the WebSocket server is enabled, and host, port, and password match.
- **Overlay is blank:** Confirm the overlay URL uses the correct tenant and match, then refresh the browser source.
- **Replay does not return to live:** Use the control dock's return-to-live action and confirm the live scene is selected.
- **Capture file is missing:** Check the OBS replay buffer, recording directory, and host script status. The web app cannot repair a local OBS path.
- Never paste OBS passwords into a public document or share them with viewers.