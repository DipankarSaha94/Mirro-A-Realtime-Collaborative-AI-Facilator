import { randomUUID as uid, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const token = () => randomBytes(32).toString('hex');
const bearer = req => req.headers.authorization?.replace(/^Bearer /, '') || '';
const roles = ['editor', 'commenter', 'viewer'];
const username = name => typeof name === 'string' && /^[\w-]{2,32}$/.test(name);
const lifetime = 7 * 24 * 60 * 60 * 1000;

export function installAccess(db, app, api, rooms) {
    const sql = q => db.prepare(q);
    function transaction(fn) {
        db.exec('BEGIN IMMEDIATE');
        try {
            const value = fn();
            db.exec('COMMIT');
            return value;
        } catch (err) {
            db.exec('ROLLBACK');
            throw err;
        }
    }

    // Keep existing link tokens and notification recipients. Old sessions have no expiry.
    transaction(() => {
        if (sql('PRAGMA user_version').get().user_version !== 0) return;
        db.exec(`
            ALTER TABLE sessions ADD COLUMN expires INTEGER DEFAULT 0;
            ALTER TABLE grants ADD COLUMN source TEXT DEFAULT 'link';
            ALTER TABLE grants ADD COLUMN member TEXT;
            UPDATE grants SET member=lower(hex(randomblob(16)));
            CREATE UNIQUE INDEX grant_member ON grants(member);
            CREATE UNIQUE INDEX account_grant ON grants(board,name) WHERE source!='link';
            CREATE INDEX board_grants ON grants(board);
            CREATE TABLE workspaces(wid TEXT PRIMARY KEY,owner TEXT,space TEXT, UNIQUE(owner,space));
            CREATE TABLE workspace_members(wid TEXT,name TEXT,role TEXT,PRIMARY KEY(wid,name));
            ALTER TABLE boards ADD COLUMN wid TEXT;
            CREATE INDEX workspace_boards ON boards(wid);
            UPDATE boards SET owner=NULL WHERE owner='Owner' AND title='Evaluation' AND space='Demo'
                AND 3=(SELECT count(DISTINCT role) FROM grants WHERE board=boards.id AND name=role AND role!='owner');
            INSERT INTO workspaces SELECT lower(hex(randomblob(16))), owner,space FROM boards
                WHERE owner IS NOT NULL GROUP BY owner,space;
            UPDATE boards SET wid=(SELECT wid FROM workspaces w WHERE w.owner=boards.owner AND w.space=boards.space);
            UPDATE grants SET source='account' WHERE role='owner' AND board IN (SELECT id FROM boards WHERE owner IS NOT NULL);
            PRAGMA user_version=1;
        `);
    });
    sql('DELETE FROM sessions WHERE expires<=?').run(Date.now());
    const session = key => sql('SELECT name,expires FROM sessions WHERE token=? AND expires>?').get(key, Date.now());
    function signed(fn) {
        return (req,res) => {
            const account = session(bearer(req));
            return account ? fn(req,res,account.name) : res.sendStatus(401);
        };
    }
    function disconnect(client, reason) {
        client.detach();
        client.end(JSON.stringify({accessChanged:reason}) + '\n');
    }
    function revokeSessions(name, keep = null) {
        const keys = sql('SELECT token FROM sessions WHERE name=?').all(name).filter(row => row.token !== keep);
        for (const {token:key} of keys) logout(key);
    }
    function logout(key) {
        sql('DELETE FROM sessions WHERE token=?').run(key);
        for (const room of rooms.values()) for (const client of room.clients)
            if (client.sessionKey === key) disconnect(client,'signed-out');
    }
    app.post(['/api/login','/api/register'], async (req,res) => {
        const {name,password} = req.body;
        if (!username(name) || typeof password !== 'string' || password.length < 8) return res.sendStatus(400);
        const register = req.path === '/api/register';
        const stored = sql('SELECT hash FROM users WHERE name=?').get(name)?.hash;
        const salt = register ? token() : stored?.split('.')[0] || token();
        const hash = await derive(password,salt,64);
        if (register) {
            if (!sql('INSERT OR IGNORE INTO users VALUES(?,?)').run(name,salt+'.'+hash.toString('hex')).changes)
                return res.sendStatus(409);
        } else if (!stored || !timingSafeEqual(hash,Buffer.from(stored.split('.')[1],'hex')) ||
                   sql('SELECT hash FROM users WHERE name=?').get(name)?.hash !== stored) return res.sendStatus(401);
        const key = token();
        sql('INSERT INTO sessions(token,name,expires) VALUES(?,?,?)').run(key,name,Date.now()+lifetime);
        res.json({token:key,name});
    });
    app.post('/api/logout',(req,res) => { logout(bearer(req)); res.sendStatus(204); });
    app.post('/api/password',signed(async (req,res,name) => {
        const {current,password} = req.body;
        if (typeof current !== 'string' || typeof password !== 'string' || password.length < 8) return res.sendStatus(400);
        const {hash} = sql('SELECT hash FROM users WHERE name=?').get(name);
        const [salt,expected] = hash.split('.');
        if (!timingSafeEqual(await derive(current,salt,64),Buffer.from(expected,'hex'))) return res.sendStatus(403);
        const next = token();
        const value = next+'.'+(await derive(password,next,64)).toString('hex');
        if (!session(bearer(req)) || !sql('UPDATE users SET hash=? WHERE name=? AND hash=?').run(value,name,hash).changes)
            return res.sendStatus(401);
        revokeSessions(name,bearer(req));
        res.sendStatus(204);
    }));

    function grant(board,role,name,source='link') {
        const key = token();
        sql('INSERT INTO grants(token,board,role,name,source,member) VALUES(?,?,?,?,?,?)')
            .run(key,board,role,name,source,uid());
        return key;
    }
    function workspace(owner,space) {
        sql('INSERT OR IGNORE INTO workspaces VALUES(?,?,?)').run(uid(),owner,space);
        return sql('SELECT wid FROM workspaces WHERE owner=? AND space=?').get(owner,space).wid;
    }
    function create(owner,title,space) {
        const id = uid();
        const wid = owner ? workspace(owner,space) : null;
        sql('INSERT INTO boards(id,title,space,owner,wid) VALUES(?,?,?,?,?)').run(id,title,space,owner,wid);
        if (!owner) return {board_id:id,owner_token:grant(id,'owner','Owner')};
        grant(id,'owner',owner,'account');
        for (const m of sql('SELECT name,role FROM workspace_members WHERE wid=?').all(wid))
            grant(id,m.role,m.name,'workspace');
        return {board_id:id};
    }
    if (process.env.ENABLE_EVAL === 'true') app.post('/api/eval/session',(req,res) => {
        res.json(transaction(() => {
            const data = create(null,'Evaluation','Demo');
            for (const role of roles) data[role+'_token'] = grant(data.board_id,role,role);
            return data;
        }));
    });
    const boards = name => sql(`SELECT b.id,b.title,b.space,b.owner,b.wid,g.role,g.source FROM grants g
        JOIN boards b ON b.id=g.board WHERE g.source!='link' AND g.name=? ORDER BY b.rowid DESC`).all(name);
    app.get('/api/boards',signed((req,res,name) => res.json(boards(name))));
    app.post('/api/boards',signed((req,res,name) => {
        const title = String(req.body.title||'').trim() || 'Untitled';
        const space = String(req.body.space||'').trim() || 'Personal';
        if (title.length>120 || space.length>80) return res.sendStatus(400);
        res.json(transaction(() => create(name,title,space)));
    }));
    app.get('/api/dashboard',signed((req,res,name) => {
        const spaces = sql(`SELECT w.*, CASE WHEN w.owner=? THEN 'owner' ELSE m.role END AS role
            FROM workspaces w LEFT JOIN workspace_members m ON w.wid=m.wid AND m.name=?
            WHERE w.owner=? OR m.name=? ORDER BY w.space`).all(name,name,name,name);
        res.json({name,spaces,boards:boards(name),expires:session(bearer(req)).expires});
    }));
    app.post('/api/workspaces',signed((req,res,name) => {
        const space = String(req.body.space||'').trim();
        if (!space || space.length>80) return res.sendStatus(400);
        res.json({wid:workspace(name,space)});
    }));

    function update(board,name,role,source,changed,override=false) {
        const old = sql("SELECT * FROM grants WHERE board=? AND name=? AND source!='link'").get(board,name);
        if (old?.role === 'owner') return;
        if (old && source === 'workspace' && old.source === 'account' && !override) return;
        if (!old) {
            if (role) grant(board,role,name,source);
            return;
        }
        if (old.source === source && old.role === role) return;
        changeGrant(old,role,source,changed);
    }
    function changeGrant(old,role,source,changed) {
        if (role) sql('UPDATE grants SET role=?,source=? WHERE member=?').run(role,source,old.member);
        else {
            sql('DELETE FROM notifications WHERE recipient=?').run(old.token);
            sql('DELETE FROM grants WHERE member=?').run(old.member);
        }
        changed.push({board:old.board,key:old.token,reason:role?'role':'removed'});
    }
    function applyChanges(fn) {
        const changed = [];
        transaction(() => fn(changed));
        for (const {board,key,reason} of changed) {
            for (const client of rooms.get(board)?.clients || [])
                if (client.recipient === key) disconnect(client,reason);
        }
    }
    const registered = name => username(name) && sql('SELECT 1 FROM users WHERE name=?').get(name);
    const validRole = role => roles.includes(role) || role === null;
    app.all('/api/workspaces/:wid/members',signed((req,res,owner) => {
        const {wid} = req.params;
        if (!sql('SELECT 1 FROM workspaces WHERE wid=? AND owner=?').get(wid,owner)) return res.sendStatus(403);
        if (req.method === 'GET') return res.json(sql('SELECT name,role FROM workspace_members WHERE wid=?').all(wid));
        if (req.method !== 'POST') return res.sendStatus(405);
        const {name,role} = req.body;
        if (!validRole(role) || name === owner) return res.sendStatus(400);
        if (!registered(name)) return res.sendStatus(404);
        applyChanges(changed => {
            if (role) sql('INSERT OR REPLACE INTO workspace_members VALUES(?,?,?)').run(wid,name,role);
            else sql('DELETE FROM workspace_members WHERE wid=? AND name=?').run(wid,name);
            for (const {id} of sql('SELECT id FROM boards WHERE wid=?').all(wid))
                update(id,name,role,'workspace',changed);
        });
        res.sendStatus(204);
    }));
    api.post('/share',(req,res) => {
        const {role,name} = req.body;
        if (req.user.role !== 'owner' || !roles.includes(role)) return res.sendStatus(403);
        res.json({token:grant(req.room.id,role,username(name)?name:role)});
    });
    api.get('/members',(req,res) => {
        if (req.user.role !== 'owner') return res.sendStatus(403);
        res.json(sql(`SELECT g.member,g.name,g.role,g.source,m.role AS inheritedRole FROM grants g
            JOIN boards b ON b.id=g.board LEFT JOIN workspace_members m
            ON g.source!='link' AND m.wid=b.wid AND m.name=g.name
            WHERE g.board=? AND g.role!='owner' ORDER BY g.name`).all(req.room.id));
    });
    api.post('/members',(req,res) => {
        if (req.user.role !== 'owner') return res.sendStatus(403);
        const {name,role,member} = req.body;
        const board = req.room.id;
        if (!validRole(role)) return res.sendStatus(400);
        if (member) {
            const link = sql("SELECT * FROM grants WHERE board=? AND member=? AND source='link' AND role!='owner'").get(board,member);
            if (!link) return res.sendStatus(404);
            applyChanges(changed => changeGrant(link,role,'link',changed));
        } else {
            const {owner,wid} = sql('SELECT owner,wid FROM boards WHERE id=?').get(board);
            if (name === owner) return res.sendStatus(400);
            if (!registered(name)) return res.sendStatus(404);
            const inherited = sql('SELECT role FROM workspace_members WHERE wid=? AND name=?').get(wid,name);
            applyChanges(changed => update(board,name,role || inherited?.role || null,
                !role && inherited ? 'workspace' : 'account',changed,true));
        }
        res.sendStatus(204);
    });

    return function authorize(req) {
        const key = bearer(req);
        const account = session(key);
        const match = account ? "source!='link' AND name=?" : "source='link' AND token=?";
        const row = sql('SELECT role,name,title,space,token FROM grants JOIN boards ON board=id WHERE board=? AND '+match)
            .get(req.params.id,account?.name || key);
        if (!row) return false;
        const {token:recipient,...user} = row;
        req.recipient = recipient;
        req.account = account;
        req.sessionKey = account ? key : null;
        req.user = user;
        return true;
    };
}
