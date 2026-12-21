# Mirro

Mirro is a shared whiteboard for retrospectives and architecture workshops. A team can sketch a system, sort sticky notes into themes and leave with an editable summary and next steps.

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

* **Connected AI** reads `OPENAI_API_KEY` from the server environment at startup. Optionally set `OPENAI_MODEL` (default `gpt-4o-mini`). Restart after changing these. The worker sends selected note IDs and text for clustering, the prompt for diagrams, or nonempty board text for summaries to OpenAI. Only use content you can share. Provider errors fail the request.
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

Run `npm test` for convergence, permission denials, comments, concurrent writes from ten editor grants, compaction, restart, local worker modes and version restore. Tests use a disposable SQLite database.

For the optional Chrome smoke test install Playwright separately and set `PLAYWRIGHT_PATH` to its module directory if needed. Start an isolated server with evaluation enabled and no AI key. Set `BASE_URL` to its address (test default `http://localhost:3107`) and run `node smoke.mjs`. This creates test data. It registers a user, checks diagram undo/redo, seeds 2,000 objects and edits through six isolated Chrome contexts including an offline edit. Local runs reached an editable note in 0.84–1.32 seconds per context. Timing covers navigation through opening the text editor. Hosted latency and sustained frame rate still need measurement.

## Deployment

```sh
docker build -t mirro .
docker run --rm -p 3000:3000 -v mirro-data:/data -e ENABLE_EVAL=true -e OPENAI_API_KEY mirro
```

Use a single long-running Node 24 instance with a persistent writable volume. The container sets `DB=/data/mirro.sqlite`. Outside Docker the default is `mirro.sqlite`. The server honors `PORT` (default 3000). Leave `HOST` unset in the container. Terminate HTTPS at a proxy that allows long-lived responses and disables stream buffering. Run the demo and smoke checks against the deployed address before submitting a live link.

**Deployment status** — Local verification only. The Docker image, hosted URL, voice input and live model calls have not been verified. Share links and sessions are bearer credentials without expiry or revocation. Evaluation mode permits anonymous board creation and can incur AI costs. Limit traffic and spending before exposing it. Disable evaluation after judging. For a public production service add rate limits, grant revocation, stricter validation of client clocks, room eviction and a durable job queue.

[MIT license](LICENSE)
