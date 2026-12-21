import { router, listen, acceptsGzip } from './http.mjs';
import { createGzip, constants } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID as uid, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
const derive = promisify(scrypt);
import { Worker } from 'node:worker_threads';
import { Board, valid } from './public/model.js';
import { configuration } from './ai.mjs';
const ai = configuration();
const db = new DatabaseSync(process.env.DB || 'mirro.sqlite');
db.exec(`PRAGMA journal_mode=${process.env.SQLITE_JOURNAL === 'DELETE' ? 'DELETE' : 'WAL'};
PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS ai_usage(board TEXT, time INTEGER);
CREATE INDEX IF NOT EXISTS ai_usage_time ON ai_usage(time);
CREATE TABLE IF NOT EXISTS users(name PRIMARY KEY, hash);
CREATE TABLE IF NOT EXISTS sessions(token PRIMARY KEY,name);
CREATE TABLE IF NOT EXISTS boards(id PRIMARY KEY,title,space,owner,snapshot);
CREATE TABLE IF NOT EXISTS grants(token PRIMARY KEY,board,role,name);
CREATE TABLE IF NOT EXISTS changes(seq INTEGER PRIMARY KEY,board,data);
CREATE INDEX IF NOT EXISTS byboard ON changes(board);
CREATE TABLE IF NOT EXISTS versions(id PRIMARY KEY,board,time,label,data);
CREATE TABLE IF NOT EXISTS comments(id PRIMARY KEY,board,object,author,text,time);
CREATE TABLE IF NOT EXISTS notifications(
    recipient TEXT, comment_id TEXT, seen INTEGER DEFAULT 0,
    PRIMARY KEY(recipient, comment_id)
);`);
const sql = q => db.prepare(q);
const app = router(), rooms = new Map();
// Disconnected rooms can always be reconstructed from the snapshot and log.
setInterval(() => {
    for (const [id, room] of rooms) {
        if (!room.clients.size && Date.now() - room.lastUsed > 300000) rooms.delete(id);
    }
}, 60000).unref();
const token = () => randomBytes(32).toString('hex');
const writer = role => ['editor', 'owner'].includes(role);

app.get('/healthz', (req, res) => {
    try {
        sql('SELECT id FROM boards LIMIT 1').get();
        res.json({ status: 'ok' });
    } catch {
        res.sendStatus(503);
    }
});

// The global budget also covers anonymous evaluation boards and survives restarts.
function limit(name, fallback) {
    const value = Number(process.env[name] ?? fallback);
    if (!Number.isSafeInteger(value) || value < 1) throw Error('Invalid ' + name);
    return value;
}
const perMinute = limit('AI_BOARD_PER_MINUTE', 6);
const perDay = limit('AI_DAILY_LIMIT', 100);
const maxWorkers = limit('AI_CONCURRENCY', 2);
let activeWorkers = 0;
function reserveAI(board) {
    if (activeWorkers >= maxWorkers) return 3;
    const now = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
        sql('DELETE FROM ai_usage WHERE time<=?').run(now - 86400000);
        const daily = sql('SELECT count(*) AS n, min(time) AS oldest FROM ai_usage').get();
        const recent = sql('SELECT count(*) AS n, min(time) AS oldest FROM ai_usage WHERE board=? AND time>?').get(board, now - 60000);
        const until = Math.max(daily.n >= perDay ? daily.oldest + 86400000 : 0,
            recent.n >= perMinute ? recent.oldest + 60000 : 0);
        if (!until) sql('INSERT INTO ai_usage VALUES(?,?)').run(board, now);
        db.exec('COMMIT');
        return Math.max(0, Math.ceil((until - now) / 1000));
    } catch (error) {
        db.exec('ROLLBACK');
        throw error;
    }
}

function broadcast(room, msg) {
    const line = JSON.stringify(msg) + '\n';
    for (const client of room.clients)
        client.write(line);
}

function open(id) {
    if (rooms.has(id)) {
        const room = rooms.get(id);
        room.lastUsed = Date.now();
        return room;
    }
    const model = new Board();
    const snapshot = sql('SELECT snapshot FROM boards WHERE id=?').get(id).snapshot;
    if (snapshot)
        model.load(JSON.parse(snapshot));
    const tail = sql('SELECT data FROM changes WHERE board=? ORDER BY seq').all(id);
    for (const row of tail)
        model.apply(JSON.parse(row.data));
    const room = { model, clients: new Set(), id, count: tail.length, lastUsed: Date.now() };
    rooms.set(id, room);
    return room;
}

function commit(room, ops) {
    const { id, model } = room;
    sql('INSERT INTO changes(board,data) VALUES(?,?)').run(id, JSON.stringify(ops));
    model.apply(ops);
    room.snapshotJSON = undefined;
    if (++room.count >= 100) {
        db.exec('BEGIN');
        sql('UPDATE boards SET snapshot=? WHERE id=?').run(JSON.stringify(model.snapshot()), id);
        sql('DELETE FROM changes WHERE board=?').run(id);
        db.exec('COMMIT');
        room.count = 0;
    }
    broadcast(room, { ops });
}

function grant(board, role, name) {
    const key = token();
    sql('INSERT INTO grants VALUES(?,?,?,?)').run(key, board, role, name);
    return key;
}

function create(owner, title, space) {
    const id = uid();
    sql('INSERT INTO boards VALUES(?,?,?,?,NULL)').run(id, title, space, owner);
    return { board_id: id, owner_token: grant(id, 'owner', owner) };
}
app.post(['/api/login', '/api/register'], async (req, res) => {
    const { name, password } = req.body;
    if (!/^[\w-]{2,32}$/.test(name || '') || typeof password !== 'string' || password.length < 8)
        return res.sendStatus(400);
    const register = req.path === '/api/register';
    const stored = sql('SELECT hash FROM users WHERE name=?').get(name)?.hash;
    const salt = register ? token() : stored?.split('.')[0] || token();
    const hash = await derive(password, salt, 64);
    if (register) {
        if (!sql('INSERT OR IGNORE INTO users VALUES(?,?)').run(name, salt + '.' + hash.toString('hex')).changes)
            return res.sendStatus(409);
    }
    else if (!stored || !timingSafeEqual(hash, Buffer.from(stored.split('.')[1], 'hex')))
        return res.sendStatus(401);
    const key = token();
    sql('INSERT INTO sessions VALUES(?,?)').run(key, name);
    res.json({ token: key, name });
});
const bearer = req => req.headers.authorization?.replace(/^Bearer /, '') || '';
app.all('/api/boards', (req, res) => {
    const name = sql('SELECT name FROM sessions WHERE token=?').get(bearer(req))?.name;
    if (!name)
        return res.sendStatus(401);
    if (req.method === 'POST')
        return res.json(create(name, String(req.body.title || 'Untitled'), String(req.body.space || 'Personal')));
    res.json(sql("SELECT id,title,space,token FROM boards JOIN grants ON board=id WHERE owner=? AND role='owner'").all(name));
});
const evaluation = process.env.ENABLE_EVAL === 'true';
if (evaluation)
    app.post('/api/eval/session', (req, res) => {
        const session = create('Owner', 'Evaluation', 'Demo');
        for (const role of ['editor', 'commenter', 'viewer'])
            session[role + '_token'] = grant(session.board_id, role, role);
        res.json(session);
    });
const access = (id, key) => sql('SELECT role,name,title,space FROM grants JOIN boards ON board=id WHERE board=? AND token=?').get(id, key);
const api = router('/api/boards/:id');
api.get('/', (req, res) => res.json({ ...req.user, ai: ai.provider !== 'local', ...ai }));
api.post('/share', (req, res) => {
    const { role, name } = req.body;
    if (req.user.role !== 'owner' || !['editor', 'commenter', 'viewer'].includes(role))
        return res.sendStatus(403);
    res.json({ token: grant(req.room.id, role, /^[\w-]{1,32}$/.test(name || '') ? name : role) });
});
if (evaluation) {
    api.get('/objects', (req, res) => res.json({ objects: req.room.model.list() }));
    function change(req, res) {
        const id = req.params.oid || uid();
        if (req.params.oid && !req.room.model.get(id)?.type)
            return res.sendStatus(404);
        const fields = req.params.oid ? req.body : { x: 0, y: 0, w: 180, h: 130, text: '', ...req.body };
        if (!valid(fields) || (!req.params.oid && !fields.type))
            return res.sendStatus(400);
        commit(req.room, req.room.model.stamp([{ id, fields }], 'server'));
        res.json({ id });
    }
    api.post('/objects', change);
    api.patch('/objects/:oid', change);
}
api.get('/comments', (req, res) => res.json(sql('SELECT * FROM comments WHERE board=? ORDER BY time').all(req.room.id)));
api.post('/comments', (req, res) => {
    const { object, text } = req.body;
    if (!req.room.model.get(object)?.type || typeof text !== 'string' || !text.trim())
        return res.sendStatus(400);
    res.json(postComment(req, object, text, req.user.name));
});

function postComment(req, object, text, author) {
    const comment = { id: uid(), board: req.room.id, object, author, text, time: Date.now() };
    const sender = author === 'Mirro AI' ? '' : bearer(req);
    db.exec('BEGIN');
    try {
        sql('INSERT INTO comments VALUES(?,?,?,?,?,?)').run(...Object.values(comment));
        sql(`INSERT INTO notifications(recipient,comment_id)
             SELECT token, ? FROM grants WHERE board=? AND token<>?`).run(comment.id, comment.board, sender);
        db.exec('COMMIT');
    } catch (error) {
        db.exec('ROLLBACK');
        throw error;
    }
    for (const client of req.room.clients)
        client.write(JSON.stringify({ comment, incoming: client.recipient !== sender }) + '\n');
    return comment;
}

api.post('/notifications/read', (req, res) => {
    const { ids } = req.body;
    if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string'))
        return res.sendStatus(400);
    const recipient = bearer(req);
    // Only mark the entries displayed when the user clicked, even if a new reply arrived.
    sql(`UPDATE notifications SET seen=1 WHERE recipient=?
         AND comment_id IN (SELECT value FROM json_each(?))`).run(recipient, JSON.stringify(ids));
    for (const client of req.room.clients)
        if (client.recipient === recipient)
            client.write(JSON.stringify({ read: ids }) + '\n');
    res.sendStatus(204);
});

function save(room, label) {
    sql('INSERT INTO versions VALUES(?,?,?,?,?)').run(uid(), room.id, Date.now(), label, JSON.stringify(room.model.list()));
}
api.get('/versions', (req, res) => res.json(sql('SELECT id,time,label FROM versions WHERE board=? ORDER BY time DESC').all(req.room.id)));
api.post('/versions', (req, res) => { save(req.room, req.user.name); res.sendStatus(201); });
api.post('/restore/:version', (req, res) => {
    const row = sql('SELECT data FROM versions WHERE id=? AND board=?').get(req.params.version, req.room.id);
    if (!row)
        return res.sendStatus(404);
    save(req.room, 'Before restore');
    const model = req.room.model;
    const changes = model.list().map(o => ({ id: o.id, fields: { deleted: true } }));
    for (const { id, ...fields } of JSON.parse(row.data))
        changes.push({ id, fields: { color: '', from: '', to: '', deleted: false, ...fields } });
    commit(req.room, model.stamp(changes, 'server'));
    res.sendStatus(204);
});
api.post('/ai', async (req, res) => {
    const { task, prompt, ids } = req.body;
    if (!['cluster', 'diagram', 'summary', 'critique'].includes(task))
        return res.sendStatus(400);
    if (task === 'diagram' && (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 4000))
        return res.json({error:'Enter a system description of up to 4,000 characters.'});
    const objects = req.room.model.list();
    const selected = new Set(Array.isArray(ids) ? ids : []);
    let notes = task === 'diagram' ? [] : objects.filter(o => o.text && (task !== 'cluster' || (o.type === 'sticky' && selected.has(o.id)))).map(({ id, text }) => ({ id, text }));
    if (task === 'critique') {
        if (ai.provider === 'local') return res.json({error:'Configure an AI provider for design critique.'});
        const links = objects.filter(o => o.type === 'connector');
        notes = objects.filter(o => ['rect','ellipse'].includes(o.type) && o.text)
            .map(({id,text}) => ({id,text, connectsTo:links.filter(l => l.from === id).map(l => l.to)}));
        if (!notes.length) return res.json({error:'Create a diagram with labelled shapes first.'});
    }
    if (task === 'cluster' && !notes.length)
        return res.sendStatus(400);
    const job = {task, notes, prompt: task === 'diagram' ? prompt : undefined};
    if (Buffer.byteLength(JSON.stringify(job)) > 256000)
        return res.json({error:'This board is too large for one AI request. Reduce the input and retry.'});
    const retry = reserveAI(req.room.id);
    if (retry) {
        res.setHeader('Retry-After', retry);
        return res.sendStatus(429);
    }
    const worker = new Worker(new URL('./worker.mjs', import.meta.url), { workerData: job });
    activeWorkers++;
    worker.once('exit', () => activeWorkers--);
    const timeout = setTimeout(() => { worker.terminate(); res.sendStatus(504); }, 60000);
    worker.once('message', result => {
        clearTimeout(timeout);
        if (res.headersSent) return;
        if (task === 'critique' && result.findings) {
            const comments = result.findings.filter(f => !req.room.model.get(f.id)?.deleted)
                .map(f => postComment(req, f.id, f.text, 'Mirro AI'));
            return res.json({provider: result.provider, comments});
        }
        res.json(result);
    });
    worker.once('error', () => { clearTimeout(timeout); if (!res.headersSent)
        res.sendStatus(502); });
});
api.get('/stream', (req, res) => {
    const room = req.room;
    const compressed = acceptsGzip(req);
    if (compressed) res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    // Flush each message so a single small cursor or comment arrives immediately.
    const client = compressed ? createGzip({level: 2, flush: constants.Z_SYNC_FLUSH}) : res;
    if (compressed) {
        client.on('error', () => res.destroy());
        client.pipe(res);
    }
    client.recipient = bearer(req);
    room.clients.add(client);
    const inbox = sql(`SELECT c.*, n.seen FROM notifications n JOIN comments c ON c.id=n.comment_id
        WHERE n.recipient=? AND c.board=? ORDER BY c.time DESC,c.rowid DESC`).all(client.recipient, room.id);
    // Share only the board rows across readers. Permissions and inboxes are per grant.
    room.snapshotJSON ??= JSON.stringify(room.model.snapshot());
    const user = { ...req.user, ai: ai.provider !== 'local', ...ai };
    client.write('{"snapshot":' + room.snapshotJSON + ',"user":' + JSON.stringify(user) + ',"inbox":' + JSON.stringify(inbox) + '}\n');
    const heartbeat = setInterval(() => client.write('{}\n'), 15000);
    res.on('close', () => {
        clearInterval(heartbeat);
        room.clients.delete(client);
        if (compressed) client.destroy();
    });
});
api.post('/presence', (req, res) => {
    const { peer, x, y } = req.body;
    if (typeof peer === 'string' && Number.isFinite(x) && Number.isFinite(y))
        broadcast(req.room, { peer, x, y, name: req.user.name });
    res.sendStatus(204);
});
api.post('/sync', (req, res) => {
    const { ops } = req.body;
    if (!Array.isArray(ops) || !ops.every(({ id, fields, t }) => typeof id === 'string' && valid(fields) && Array.isArray(t) && Number.isSafeInteger(t[0]) && t[0] > 0 && t[0] < 1e14 && typeof t[1] === 'string'))
        return res.sendStatus(400);
    commit(req.room, ops);
    res.sendStatus(204);
});
listen(Number(process.env.PORT || 3000), req => {
    req.user = access(req.params.id, bearer(req));
    if (!req.user)
        return false;
    const role = req.user.role;
    const endpoint = req.path.slice(('/api/boards/' + req.params.id).length);
    const personal = req.method === 'POST' && ['/presence', '/notifications/read'].includes(endpoint);
    if (req.method !== 'GET' && !writer(role) && !personal && !(role === 'commenter' && endpoint === '/comments'))
        return false;
    req.room = open(req.params.id);
    return true;
});
