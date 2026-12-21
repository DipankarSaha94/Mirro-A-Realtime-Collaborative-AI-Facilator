# Mirro

Mirro is a shared whiteboard for retrospectives and architecture workshops. A team can sketch a system, sort sticky notes into themes and leave with an editable summary and next steps.

[Open the live whiteboard](https://mirro-ai.alwaysdata.net/) · [Check server health](https://mirro-ai.alwaysdata.net/healthz)

## Run locally

Use Node.js 24 with built-in SQLite and a recent Chrome or Edge. The app and API tests have no npm dependencies. From the repository root in PowerShell, run

```powershell
$env:HOST = "localhost"
$env:ENABLE_EVAL = "true"
npm.cmd start
```

Open [Mirro](http://localhost:3000). Register a username and a password of at least eight characters. Create a board and enter a workspace name. The board title takes you back to your library. Workspace names group boards under the account. Permissions are per board.

For an instant presentation, run `node demo.mjs` in another terminal. Each run creates a fresh retro with six notes and prints four private links. Open the owner and editor links side by side. Keep owner links out of screenshots and public commits. Set `BASE_URL` for a different host.

### Facilitation modes

* **Gemini on Windows** — Stop the previous server, run `npm.cmd run gemini` and enter your Google AI Studio key at the hidden prompt. The launcher sets localhost and evaluation mode for this process. Enter the key again on each restart. Keep it out of Git, screenshots and chat.
* **Server configuration** — Set `GEMINI_API_KEY` as a server secret and optionally `GEMINI_MODEL` (default `gemini-3.1-flash-lite`). OpenAI uses `OPENAI_API_KEY` and `OPENAI_MODEL` (default `gpt-4o-mini`). Set `AI_PROVIDER` to `gemini`, `openai` or `local` to force a choice. Otherwise Gemini takes precedence over OpenAI, then local. Restart after changes.
* **Verify live AI** — Open Facilitate and generate a URL shortener. Check the success message for the provider name. Choose Critique system design to post AI comments on labelled rectangles and ellipses. These comments persist separately from canvas undo history. A quota error (HTTP 429) generates a labelled local result for the three canvas tasks. Critique requires live AI. Other provider failures leave the canvas unchanged.
* **Data sharing** — The selected provider receives selected sticky IDs and text for clustering, the description for diagrams, nonempty board text and IDs for summaries, or component names, IDs and outgoing links for critiques. Use synthetic data for free-tier demos. See [Gemini API pricing and data use](https://ai.google.dev/gemini-api/docs/pricing).
* **Local demo** runs when the key is absent. It groups notes by keywords, builds a URL shortener or a sequence such as `Web -> API -> Database`, and extracts text and action phrases. This deterministic fallback tests the interaction without a model call.

## 20-minute walkthrough

| Time | Demonstration | Code to explain |
| --- | --- | --- |
| 0–3 min | Introduce the launch retro. Open Share, name an invitee and create a viewer link. Show its restricted controls. | [Server permissions](server.mjs) check the bearer token and board before authorizing a route. |
| 3–6 min | Drag a note in one window. Double-click it in the other and save text. Resize with the lower-right handle. Draw a connector by dragging between shapes. | [Canvas](public/app.js) converts screen coordinates to board coordinates, skips offscreen shapes and commits changes on release. |
| 6–9 min | Save a version under History. Take one tab offline in DevTools. Change note text there while moving it online. Reconnect and verify both changes. | [Shared CRDT](public/model.js) merges fields independently. Show the update log and snapshots. |
| 9–12 min | Shift-click the six notes, choose Facilitate and cluster. Click the zoom percentage in the second window to fit the board. Undo once and redo. | [Worker](worker.mjs) returns groups. The initiating tab applies one batch of edits and retains the inverse. |
| 12–15 min | Generate a URL shortener, move a node and show that the arrow follows. Summarize the board and edit an action. | The worker returns graph indices or summary text. The client creates ordinary canvas objects. |
| 15–17 min | Use the commenter link to select a note and post `@Owner review this`. Show the notification. Restore the saved version. | Comments use object IDs. Restore emits newer field writes and saves the displaced board first. |
| 17–20 min | Show the tests and discuss same-field conflicts, load time and deployment constraints. | [API tests](mirro.test.mjs) and [browser test](smoke.mjs). |

Drag empty space to pan, scroll to zoom, click the zoom percentage to fit, press Delete to remove selected objects and use Ctrl/Cmd+Z or Shift+Ctrl/Cmd+Z for undo and redo. The **•••** menu includes retro and journey templates, voice input where supported, PNG, SVG with an embedded raster image, and print-to-PDF. Voice requires browser support and microphone permission.

## Comment notifications

Open the demo owner and commenter links side by side. Post a comment on a sticky note from the commenter window. The owner sees a clickable popup and an unread count on the bell. Try a second comment with `@Owner` to see a mention. Mentions match the full display name without regard to case.

The bell lists newest comments first. Click an entry to select the object, center it, open its thread and mark the entry read. **Mark as read** and **Mark all as read** keep entries in the inbox. Each existing board link except the sender gets a notification for new comments. People using the same link share read status. SQLite retains notifications through refreshes and server restarts. Notifications start with comments posted after this feature is enabled. Popups appear inside an open board. Missed comments appear in the inbox on reconnect.

## Architecture and trade-offs

```text
Canvas + local cache ── POST /sync ──┐
Evaluation API ──────── POST/PATCH ──┴─ Board.apply ── SQLite log + snapshots
          ▲                                 │
          └──── authenticated NDJSON stream ─┘
Facilitate ── POST /ai ── worker thread ── client edit batch ── /sync
```

* **Conflict resolution.** Each object has a last-writer-wins register per field. Each change carries a Lamport counter and actor ID. The higher counter wins, then the lexicographically higher actor breaks ties. Replaying a change is safe. Concurrent edits to x and text both survive. Two edits to the same text field choose one entire string. Deletion is a tombstone. The server stamps evaluation writes with its own actor.
* **Offline behavior.** An open tab applies changes immediately and queues them in local storage. On reconnect it loads a snapshot, reapplies pending operations and retries delivery. Keep the tab open until Live. Cold offline startup, replay after closing the tab and offline comments are unsupported. Browser storage quotas apply.
* **History.** SQLite uses WAL. Every batch goes into the incremental log before broadcast. After 100 batches a transaction replaces the snapshot including field clocks and clears that board's log. Restart loads the snapshot then the ordered tail. Explicit versions store visible objects separately. Restore preserves comments and writes new operations.
* **Undo.** Each tab records inverse fields for local batches. Undo checks the field stamp to avoid overwriting a later remote change. The AI requester can undo a whole result in one step and everyone sees the inverse. Other users do not inherit the requester's undo stack. Reload clears it.
* **Realtime.** [HTTP routing](http.mjs), API, persistence and streaming share one Node process. Presence is transient. Each AI request starts a separate worker thread with a 60-second timeout. The client must stay connected to receive and apply the result. There is no durable AI queue or Redis fan-out.

## Evaluation API

Enable with `ENABLE_EVAL=true`. The default is off. Start with `POST /api/eval/session` without credentials. The JSON response contains `board_id`, `owner_token`, `editor_token`, `commenter_token` and `viewer_token`. Open `/#<board_id>/<token>` in a browser. For HTTP calls use `Authorization: Bearer <token>`.

| Method and path | Effect |
| --- | --- |
| GET /api/boards/{board_id}/objects | Returns `{"objects":[...]}` for any role |
| POST /api/boards/{board_id}/objects | Owner/editor creates an object and receives `{"id":"..."}` |
| PATCH /api/boards/{board_id}/objects/{id} | Owner/editor changes supplied fields |

Example body for creation

```json
{"type":"sticky","x":120,"y":160,"w":180,"h":130,"text":"Fix slow search"}
```

Other types are `rect`, `ellipse`, `text`, `connector` and `frame`. Commenters can post to object threads. Viewers can read and send cursor positions. Only owners issue share links.

## Verification

### Benchmark a 2,000-object board

Run these commands from the repository root. The local command expects Mirro running with `ENABLE_EVAL=true` in another terminal. The hosted command works independently.

| Command | Target |
| --- | --- |
| `npm.cmd run benchmark` | Localhost port 3000, or the address set in `BASE_URL` |
| `npm.cmd run benchmark -- --live` | Public alwaysdata deployment |
| `npm.cmd run benchmark -- --live --clients=6` | Six simultaneous Chrome contexts on the hosted board |
| `npm.cmd run benchmark -- --show-link` | Print the private editor URL for visual inspection. Click the zoom percentage to fit all notes. |

Use `npm` instead of `npm.cmd` outside Windows. The benchmark needs installed Chrome and Playwright. It checks `PLAYWRIGHT_PATH`, local packages and the bundled Codex runtime. If Playwright is missing, run `npm install --no-save --package-lock=false playwright`.

Each invocation creates **one persistent test board** with 2,000 sticky notes in a 50 × 40 grid. It uses no AI credits. The seed and object verification requests run before the timed navigation. Each browser starts with a fresh context. **liveMs** measures navigation to the Live indicator. **editableMs** includes opening a note and verifying its expected text in an editable field. All clients must finish in under 2,000 ms to pass. Exit codes are 0 for pass, 1 for a missed time target and 2 for a setup or verification error. This measures initial interactivity only. Test pan and zoom separately using the optional private link.

**Measured results on alwaysdata** — For the same benchmark, a single browser took 2,327 ms before optimization and 1,687 ms afterward. In the optimized six-context run, editable times were 1,451, 1,351, 1,531, 1,531, 1,519 and 1,535 ms. All 2,000 object IDs were verified. These are individual runs. Network conditions and shared hosting load can change the result.

The HTML starts fetching the authenticated stream while the browser loads CSS and preloads the JavaScript modules. The first stream message includes the user's permissions and inbox alongside the board snapshot. Only the serialized board rows are reused across clients, and any edit invalidates that copy. Gzip reduces transfer size while flushing every live update. Static files are compressed at startup and revalidated with ETags. Restart the server after changing static files.

### Automated checks

Run `npm test` for convergence, permission denials, comments, concurrent writes from ten editor grants, compaction, restart, local worker modes and version restore. Tests use a disposable SQLite database.

For the optional Chrome smoke test install Playwright separately and set `PLAYWRIGHT_PATH` to its module directory if needed. Start an isolated server with evaluation enabled and no AI key. Set `BASE_URL` to its address (test default `http://localhost:3107`) and run `node smoke.mjs`. This creates test data. It registers a user, checks diagram undo/redo, seeds 2,000 objects and edits through six isolated Chrome contexts including an offline edit. Local runs reached an editable note in 0.84–1.32 seconds per context. Timing covers navigation through opening the text editor. Hosted latency and sustained frame rate still need measurement.

## Free hosting for a personal demo

Use one [alwaysdata Free account](https://www.alwaysdata.com/en/) for a noncommercial demo. [Plan limits](https://help.alwaysdata.com/en/docs/admin-billing/billing/public-cloud-prices/) include 1 GB of storage, 256 MB of memory and a shared CPU. The account subdomain is the public address. The small memory budget makes testing under load important.

### Upload the runtime files

1. Choose a free account name, for example `mirro-demo`. Substitute your own account name throughout. In the dashboard, select Node.js 24 under Environment and check the SSH user and host fingerprint under [Remote access → SSH/SFTP](https://help.alwaysdata.com/en/docs/web-hosting/remote-access/ssh/).
2. From the project folder on your computer, run the commands below. Use the account's default SSH user. Verify the server fingerprint against the dashboard before accepting it. Enter any requested SSH password in the terminal only.

```powershell
npm.cmd test
npm.cmd run deploy -- mirro-demo
```

The deploy command uses tar, scp and ssh. It packs only the files listed in [deploy.mjs](deploy.mjs), uploads them to your own account, checks Node and SQLite, and switches the `mirro-current` symlink. Run `npm.cmd run bundle` for a local archive without any upload. Your existing local boards and key stay on your computer. The hosted site starts with an empty database.

### Configure the site

In **Web → Sites**, edit the default website at `mirro-demo.alwaysdata.net`. Choose [Node.js](https://help.alwaysdata.com/en/docs/web-hosting/languages/nodejs/configuration/) with a single process. Set the command to `node /home/mirro-demo/mirro-current/server.mjs`. Keep the host's assigned IP and PORT. Enable HTTPS redirection. Set these site environment variables in the dashboard, replacing the account name.

```ini
NODEJS_VERSION=24
NODE_ENV=production
DB=/home/mirro-demo/mirro-data/mirro.sqlite
SQLITE_JOURNAL=DELETE
ENABLE_EVAL=true
AI_PROVIDER=gemini
GEMINI_MODEL=gemini-3.1-flash-lite
AI_BOARD_PER_MINUTE=6
AI_DAILY_LIMIT=100
AI_CONCURRENCY=2
```

Add `GEMINI_API_KEY` separately in the site's private environment settings. Keep it out of code and screenshots. Save and restart the site. To test without Gemini first, set `AI_PROVIDER=local` and omit the API key. Use only sample content.

### Verify before sharing

1. Open `https://mirro-demo.alwaysdata.net/healthz` and check for `{"status":"ok"}`. The endpoint confirms that the app can read the database. It does not call Gemini.
2. Generate a fresh hosted board from PowerShell. The printed URLs are private access links. Publish only the base address.

```powershell
$env:BASE_URL = "https://mirro-demo.alwaysdata.net"
node demo.mjs
Remove-Item Env:BASE_URL
```

3. Open the owner and editor links on different devices. Check that both reach Live and changes arrive immediately. Test a mention and verify the unread badge. Generate a diagram and confirm the result message names Gemini. Test the microphone over HTTPS.
4. Restart the site through the dashboard, reopen the same links and verify the saved board, history and comments. Repeat the six-browser test on the host before reporting performance. Keep backups of the database outside the hosting account.
5. For updates, repeat the upload and restart the site. The database stays outside the release directories. Previous releases remain under `~/mirro-releases` and count toward storage. Disable `ENABLE_EVAL` after judging.

### Limits and automated checks

The server counts worker requests, including local fallback and failed attempts, in SQLite. Defaults allow six per board in a rolling minute and 100 across all boards in a rolling 24 hours, with two simultaneous workers. Set these limits to fit your own provider quota. The app responds with HTTP 429 and Retry-After when a local limit is reached. Provider limits and billing remain separate. The [GitHub Actions workflow](.github/workflows/ci.yml) tests a temporary database and runs the browser suite against the unpacked release without any real API keys.

## Docker deployment

```sh
docker build -t mirro .
docker run --rm -p 3000:3000 -v mirro-data:/data -e ENABLE_EVAL=true -e GEMINI_API_KEY mirro
```

Use a single long-running Node 24 instance with a persistent writable volume. The container sets `DB=/data/mirro.sqlite`. Outside Docker the default is `mirro.sqlite`. The server honors `PORT` (default 3000). Leave `HOST` unset in the container. Terminate HTTPS at a proxy that allows long-lived responses and disables stream buffering. Run the demo and smoke checks against the deployed address before submitting a live link.

**Hosted verification** — The alwaysdata deployment returned HTTP 200 for health and evaluation session creation. Chrome verified editor-to-owner sync, viewer write denial, mention notifications, thread navigation and data after reload. A separate six-context collaboration test preserved all six edits, including an offline change alongside a concurrent move. See the benchmark section for hosted load times. The server reported Gemini configuration. Live provider generation, voice, persistence across a hosted restart, Docker and the GitHub Actions run still need verification.

Board links and sessions are bearer credentials without expiry or revocation. Evaluation mode permits anonymous board creation. AI request limits do not prevent database growth or guarantee a spending cap. Use a dedicated free-tier key, monitor usage and disable evaluation after judging. Broader production use needs registration limits, grant revocation, stricter client clock validation and durable job processing.

[MIT license](LICENSE)
