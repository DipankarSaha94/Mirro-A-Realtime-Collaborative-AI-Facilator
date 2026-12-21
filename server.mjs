import { router, listen } from './http.mjs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID as uid, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
const derive = promisify(scrypt);
import { Worker } from 'node:worker_threads';
import { Board, valid } from './public/model.js';
const db = new DatabaseSync(process.env.DB || 'mirro.sqlite');
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS users(name PRIMARY KEY, hash);
CREATE TABLE IF NOT EXISTS sessions(token PRIMARY KEY,name);
CREATE TABLE IF NOT EXISTS boards(id PRIMARY KEY,title,space,owner,snapshot);
CREATE TABLE IF NOT EXISTS grants(token PRIMARY KEY,board,role,name);
CREATE TABLE IF NOT EXISTS changes(seq INTEGER PRIMARY KEY,board,data);
CREATE INDEX IF NOT EXISTS byboard ON changes(board);
CREATE TABLE IF NOT EXISTS versions(id PRIMARY KEY,board,time,label,data);
CREATE TABLE IF NOT EXISTS comments(id PRIMARY KEY,board,object,author,text,time);`);
const sql = q => db.prepare(q);
const app = router(), rooms = new Map();
const token = () => randomBytes(32).toString('hex');
const writer = role => ['editor', 'owner'].includes(role);

function broadcast(room, msg) {
    const line = JSON.stringify(msg) + '\n';
    for (const client of room.clients)
        client.write(line);
}

function open(id) {
    if (rooms.has(id))
        return rooms.get(id);
    const model = new Board();
    const snapshot = sql('SELECT snapshot FROM boards WHERE id=?').get(id).snapshot;
    if (snapshot)
        model.load(JSON.parse(snapshot));
    const tail = sql('SELECT data FROM changes WHERE board=? ORDER BY seq').all(id);
    for (const row of tail)
        model.apply(JSON.parse(row.data));
    const room = { model, clients: new Set(), id, count: tail.length };
    rooms.set(id, room);
    return room;
}

function commit(room, ops) {
    const { id, model } = room;
    sql('INSERT INTO changes(board,data) VALUES(?,?)').run(id, JSON.stringify(ops));
    model.apply(ops);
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
api.get('/', (req, res) => res.json({ ...req.user, ai: !!process.env.OPENAI_API_KEY }));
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
    const comment = { id: uid(), board: req.room.id, object, author: req.user.name, text, time: Date.now() };
    sql('INSERT INTO comments VALUES(?,?,?,?,?,?)').run(...Object.values(comment));
    broadcast(req.room, { comment });
    res.json(comment);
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
    if (!['cluster', 'diagram', 'summary'].includes(task))
        return res.sendStatus(400);
    const notes = req.room.model.list().filter(o => o.text && (task !== 'cluster' || (o.type === 'sticky' && ids?.includes(o.id)))).map(({ id, text }) => ({ id, text }));
    if (task === 'cluster' && !notes.length)
        return res.sendStatus(400);
    const worker = new Worker(new URL('./worker.mjs', import.meta.url), { workerData: { task, prompt, notes } });
    const timeout = setTimeout(() => { worker.terminate(); res.sendStatus(504); }, 60000);
    worker.once('message', result => { clearTimeout(timeout); res.json(result); });
    worker.once('error', () => { clearTimeout(timeout); if (!res.headersSent)
        res.sendStatus(502); });
});
api.get('/stream', (req, res) => {
    const room = req.room;
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    room.clients.add(res);
    res.write(JSON.stringify({ snapshot: room.model.snapshot() }) + '\n');
    const heartbeat = setInterval(() => res.write('{}\n'), 15000);
    res.on('close', () => { clearInterval(heartbeat); room.clients.delete(res); });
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
    if (req.method !== 'GET' && !writer(role) && req.path !== '/api/boards/' + req.params.id + '/presence' && !(role === 'commenter' && req.path === '/api/boards/' + req.params.id + '/comments'))
        return false;
    req.room = open(req.params.id);
    return true;
});
