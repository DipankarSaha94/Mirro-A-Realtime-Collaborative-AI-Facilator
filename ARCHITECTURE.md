# Mirro architecture

Mirro runs a browser canvas and one Node.js 24 process with a persistent SQLite database. HTTP routing, authorization and realtime rooms share that process. Each AI request runs in a worker thread. The [README](README.md) covers setup, reviewer access and the evaluation API.

## System diagram

```mermaid
flowchart LR
    UI["Browser canvas and local Board"]
    Cache["Browser local storage"]
    Eval["Evaluation client"]
    API["HTTP router and role checks"]
    Room["Live room and shared CRDT"]
    DB[("SQLite")]
    Worker["AI worker thread"]
    Model["Gemini, OpenAI or local rules"]
    UI <-->|Pending edits| Cache
    UI -->|POST sync, presence or AI| API
    Eval -->|Session and object endpoints| API
    API -->|Authorized edits| Room
    API <-->|Accounts, roles and threads| DB
    Room <-->|Snapshot and change log| DB
    Room -->|Authenticated NDJSON stream| UI
    API -->|Validated task| Worker
    Worker <-->|Request and response| Model
    Worker -->|Validated result| API
    API -->|Diagram, themes or summary| UI
```

### One edit from input to broadcast

1. The [browser](public/app.js) applies an edit to its local board, redraws immediately and queues the operation. It posts batches to `/api/boards/{board_id}/sync`.
2. The [router](http.mjs) and [access layer](access.mjs) resolve a session or guest grant. The [server](server.mjs) checks the role before accepting a write. Users with commenter access can post to threads. Viewers can send presence and update their own read state.
3. The server appends the batch to SQLite, merges it into the room, invalidates cached snapshot JSON and broadcasts operations. On connection, `GET /api/boards/{board_id}/stream` sends the initial snapshot, user context and notification inbox. Subsequent lines carry updates, presence and other events.
4. Evaluation POST and PATCH calls stamp fields on the server and use the same commit function. GET reads the merged model. The [evaluation test](evaluation.mjs) checks that an already-open browser sees the change.

## Data model

The schema lives in [server.mjs](server.mjs) and the membership migration in [access.mjs](access.mjs). The table below describes logical relationships. The application enforces these relationships.

| Records | Identifiers and stored values | Purpose |
| --- | --- | --- |
| `users`, `sessions` | Username, salted scrypt password hash, session token, expiry | Account authentication and revocation. Sessions last seven days. |
| `workspaces`, `workspace_members` | Workspace ID, owner, space name, username and role | Workspace names are unique per owner. Membership supplies inherited board access. |
| `boards` | Board ID, workspace ID, title, owner, space and snapshot | Evaluation boards have no registered owner. The owner token grants control of that evaluation board. |
| `grants` | Token, board ID, role, name, source and member identifier | Separate account, inherited and guest access. Direct board grants take precedence over inherited roles. |
| `changes` | Sequence number, board ID and serialized operation batch | Ordered log since the last snapshot. |
| `versions` | Version ID, board ID, timestamp, label and visible objects | User-visible history for restore. |
| `comments`, `notifications` | Comment ID, board and object IDs, author, message and timestamp. Each recipient and comment pair has a read flag. | Object threads and persistent inbox. A shared guest link shares read state. |
| `ai_usage` | Board ID and timestamp | Rolling limits on worker requests. |

### Conflict resolution and offline replay

[Board](public/model.js) stores one row per object. An operation contains an object ID, changed fields and a stamp consisting of a Lamport counter and actor ID. For each field, the higher counter wins. The lexicographically higher actor ID breaks a tie. Duplicate operations with the same stamp have no effect. Deletion sets a `deleted` flag and keeps the row for merging.

If one editor moves a note and another replaces its text, both changes survive. Concurrent replacements of the same text select one complete string. This keeps the merge rule simple at the cost of character-level coediting.

An open tab caches pending changes locally. On reconnect it loads the current snapshot, reapplies pending operations and retries delivery. Keep the tab open until it shows **Live**. Cold offline starts, offline comments and recovery after closing the tab are unsupported.

### Snapshot, restart and restore

After 100 batches for one board, a SQLite transaction saves all rows, including field stamps, and clears that board's incremental log. Reopening a room loads the snapshot, reconstructs the logical clock and replays remaining batches in sequence. After 103 batches on a new board, three batches remain to replay.

A saved version contains visible objects. Restoring it generates fresh operations so connected browsers see the restore and comments remain available. A version restore affects the whole board. Undo uses the requesting tab's local history.

### AI execution and undo

An editor submits a task to `POST /api/boards/{board_id}/ai`. The server checks role, input size and request limits. A [worker](worker.mjs) runs local rules or calls a [provider](ai.mjs) with server-side credentials. Provider results must match the expected task structure. The server rechecks write access when the worker returns.

For clustering, diagrams and summaries, the initiating tab converts the result into one ordinary edit batch. Undo sends inverse changes through sync and skips fields whose stamps have changed. Other participants see that reversal. They do not inherit the requester's undo stack. The bonus critique creates comments separately.

## Deployment and trade-offs

- **Single server.** In-memory rooms simplify ordering and presence. SQLite requires persistent storage. Multiple Node instances would need shared event delivery and coordinated persistence. Redis fan-out is outside the implementation.
- **Streaming HTTP.** Browsers submit edits with POST and receive newline-delimited JSON over a long-lived response. A proxy that buffers responses delays visible changes. Heartbeats and incremental gzip flushes support prompt delivery.
- **Performance.** Clients skip offscreen objects and cache drawing instructions. The server reuses serialized board rows across readers while keeping permissions and notifications specific to each user. The benchmark measures readiness to edit, not sustained frame rate.
- **AI availability.** Workers have a 60-second deadline and no durable queue. The requester must stay connected. Local rules can demonstrate three canvas tasks. Design critique requires live inference.
- **Secrets and evaluation.** Protect the database, backups, browser storage and guest URLs. Keep provider keys in private server configuration. Enable `ENABLE_EVAL=true` for judging. It lets unauthenticated callers create isolated boards and consume resources. Disable it outside evaluation where that access is unnecessary.

## Checks

Run `npm test` for role enforcement, merge ordering, retry handling and restart recovery. See [verification](README.md#verification) for the browser suites, benchmark and setup. [CI](.github/workflows/ci.yml) runs against an unpacked deployment archive using local AI rules.
