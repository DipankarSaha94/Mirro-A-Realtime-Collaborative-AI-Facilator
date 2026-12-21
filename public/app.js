import { Board, types } from './model.js';
import { createInbox } from './notifications.js';
const $ = s => document.querySelector(s), uid = () => crypto.randomUUID();
const [id, key] = location.hash.slice(1).split('/');
const session = localStorage.session;
const base = '/api/boards/' + id;
let timer;

function notify(text) {
    const out = $('output');
    out.hidden = false;
    out.textContent = text;
    clearTimeout(timer);
    timer = setTimeout(() => out.hidden = true, 4500);
}
window.onunhandledrejection = e => notify(e.reason.message);

async function api(path, body, token = key || session) {
    const r = await fetch(path.startsWith('/api') ? path : base + path, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (r.status === 429) {
        const seconds = Number(r.headers.get('Retry-After')) || 60;
        throw Error('AI request limit reached. Try again in ' + (seconds < 60 ? seconds + ' seconds.' : Math.ceil(seconds / 60) + ' minutes.'));
    }
    if (!r.ok)
        throw Error(({ 401: 'Sign in again', 403: 'Permission denied', 409: 'Username already taken', 502: 'Check AI provider settings' })[r.status] || 'Request failed (' + r.status + ')');
    if (r.headers.get('content-type')?.includes('json'))
        return r.json();
}

function button(parent, label, fn) {
    const b = document.createElement('button');
    b.textContent = label;
    b.onclick = fn;
    parent.append(b);
    return b;
}

function go(board, token) { location.hash = board + '/' + token; location.reload(); }
if (!key) {
    $('#auth').onsubmit = async (e) => {
        e.preventDefault();
        localStorage.session = (await api('/api/' + e.submitter.value, Object.fromEntries(new FormData(e.target)))).token;
        location.reload();
    };
    if (session) {
        $('#auth').hidden = true;
        $('#library').hidden = false;
        $('#logout').onclick = () => { delete localStorage.session; location.reload(); };
        $('#newBoard').onclick = async () => {
            const space = prompt('Workspace', 'Product team');
            if (!space)
                return;
            const title = prompt('Board name', 'Sprint retrospective');
            if (title) {
                const result = await api('/api/boards', { space, title });
                go(result.board_id, result.owner_token);
            }
        };
        api('/api/boards').then(list => list.forEach(b => button($('#boards'), b.space + ' / ' + b.title, () => go(b.id, b.token))));
    }
}
else
    start();

async function* messages(response) {
    if (!response?.ok) throw Error(response?.status === 403 ? 'Permission denied' : 'Board connection failed');
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) return;
            const lines = (buffer + value).split('\n');
            buffer = lines.pop();
            for (const line of lines) if (line) yield JSON.parse(line);
        }
    } finally {
        await reader.cancel().catch(() => {});
    }
}

function openStream() {
    return fetch(base + '/stream', { headers: { Authorization: 'Bearer ' + key } });
}

async function start() {
    const cache = 'board:' + id + ':' + key;
    const pendingKey = cache + ':pending:' + (sessionStorage.tabId ||= uid());
    let user, initial, stream;
    try {
        stream = messages(await (window.initialStream || openStream()));
        delete window.initialStream;
        initial = (await stream.next()).value;
        if (!initial?.snapshot) throw Error('Board connection closed');
        user = initial.user || await api('/');
        try { localStorage[cache] = JSON.stringify(user); } catch { /* Storage may be full. */ }
    }
    catch (e) {
        if (navigator.onLine || !localStorage[cache])
            throw e;
        user = JSON.parse(localStorage[cache]);
    }
    const edit = ['owner', 'editor'].includes(user.role);
    $('#home').hidden = true;
    $('#studio').hidden = false;
    $('#title').textContent = user.space + ' / ' + user.title + ' ▾';
    $('#title').onclick = () => location.assign('/');
    $('#people').textContent = user.name + ' · ' + user.role;
    $('#share').hidden = user.role !== 'owner';
    const model = new Board(), peer = uid(), peers = new Map();
    let pending = JSON.parse(localStorage[pendingKey] || '[]'), online = false, sending = false, comments = [];
    if (!initial && localStorage[cache + 'rows'])
        model.load(JSON.parse(localStorage[cache + 'rows']));
    model.apply(pending);
    let cacheTimer;
    function refresh() {
        draw();
        clearTimeout(cacheTimer);
        cacheTimer = setTimeout(() => { try {
            localStorage[cache + 'rows'] = JSON.stringify(model.snapshot());
        }
        catch {
            notify('Board too large for offline cache');
        } }, 500);
    }
    let painted = false;
    function status() {
        $('#status').textContent = !online ? 'Offline · local edits'
            : !painted ? 'Drawing…' : pending.length ? 'Saving…' : '● Live';
    }
    async function flush() {
        status();
        if (!online || sending || !pending.length)
            return;
        sending = true;
        const batch = pending.slice(0, 100);
        try {
            await api('/sync', { ops: batch });
            pending.splice(0, batch.length);
            localStorage[pendingKey] = JSON.stringify(pending);
        }
        catch {
            sending = false;
            setTimeout(flush, 2000);
            return;
        }
        sending = false;
        flush();
    }
    const inbox = createInbox(user.name, api, openThread);
    function receive(msg) {
        if (msg.snapshot) {
            inbox.load(msg.inbox || []);
            model.load(msg.snapshot);
            model.apply(pending);
            painted = false;
            online = true;
            flush();
            refresh();
            api('/comments').then(list => {
                const known = new Set(list.map(c => c.id));
                comments = list.concat(comments.filter(c => !known.has(c.id)));
                renderComments();
                draw();
            });
        }
        if (msg.ops) {
            model.apply(msg.ops);
            refresh();
        }
        if (msg.peer && msg.peer !== peer) {
            peers.set(msg.peer, { ...msg, time: Date.now() });
            draw();
        }
        if (msg.comment) {
            addComment(msg.comment);
            if (msg.incoming) inbox.receive(msg.comment);
        }
        if (msg.read) inbox.mark(msg.read);
    }
    async function connect() {
        if (initial) {
            receive(initial);
            initial = null;
        }
        while (true) {
            try {
                stream ??= messages(await openStream());
                for await (const msg of stream) receive(msg);
            } catch { /* Retry after a dropped connection. */ }
            stream = null;
            online = false;
            status();
            await new Promise(r => setTimeout(r, 1200));
        }
    }
    const undo = [], redo = [];
    function apply(changes, dest = undo) {
        if (!edit || !changes.length)
            return;
        const ops = model.stamp(changes, peer);
        const reverse = ops.map(({ id, fields, t }) => {
            const old = model.get(id);
            const inverse = old ? Object.fromEntries(Object.keys(fields).map(k => [k, old[k] ?? (k === 'deleted' ? false : '')])) : { deleted: true };
            return { id, fields: inverse, expected: Object.fromEntries(Object.keys(inverse).map(k => [k, t])) };
        });
        localStorage[pendingKey] = JSON.stringify(pending.concat(ops));
        pending.push(...ops);
        dest.push(reverse);
        model.apply(ops);
        refresh();
        flush();
    }
    function change(changes) { redo.length = 0; apply(changes); }
    function travel(src, dest) {
        const batch = src.pop() || [];
        const changes = batch.map(({ id, fields, expected }) => {
            const times = model.rows.get(id)?.times || {};
            const same = k => times[k]?.[0] === expected[k][0] && times[k]?.[1] === expected[k][1];
            return { id, fields: Object.fromEntries(Object.entries(fields).filter(([k]) => same(k))) };
        }).filter(c => Object.keys(c.fields).length);
        apply(changes, dest);
        // A restored field becomes the current local version for earlier undo entries.
        for (const { id, fields } of changes)
            for (const k of Object.keys(fields)) {
                const prev = src.flat().findLast(c => c.id === id && Object.hasOwn(c.fields, k));
                if (prev)
                    prev.expected[k] = model.rows.get(id).times[k];
            }
    }
    $('#undo').onclick = () => travel(undo, redo);
    $('#redo').onclick = () => travel(redo, undo);
    const canvas = $('canvas'), ctx = canvas.getContext('2d');
    let z = 1, ox = 0, oy = 0, selected = new Set(), tool = 'select', drag, preview = new Map(), frame, mode;
    const palette = ['#ffeb94', '#d6cbff', '#acf1cf', '#ffcec0', '#c0e4ff'];
    const world = (x, y) => ({ x: (x - ox) / z, y: (y - oy) / z });
    const center = () => world(innerWidth / 2, innerHeight / 2);
    const current = id => preview.get(id) || model.get(id);
    function items() {
        const list = model.list().map(o => current(o.id));
        return [...list.filter(o => o.type === 'frame'), ...list.filter(o => o.type !== 'frame')];
    }
    function make(type, x, y, text = '', extra = {}) {
        return { id: uid(), fields: { type, x, y, w: 180, h: type === 'text' ? 54 : 130, color: type === 'sticky' ? palette[0] : '', text, deleted: false, ...extra } };
    }
    function line(o) {
        const a = current(o.from), b = current(o.to);
        if (!a || !b || a.deleted || b.deleted)
            return [o.x, o.y, o.x + o.w, o.y + o.h];
        const x = a.x + a.w / 2, y = a.y + a.h / 2, dx = b.x + b.w / 2 - x, dy = b.y + b.h / 2 - y;
        const scale = r => Math.min(.5, r.w / 2 / Math.abs(dx || .001), r.h / 2 / Math.abs(dy || .001));
        return [x + dx * scale(a), y + dy * scale(a), x + dx * (1 - scale(b)), y + dy * (1 - scale(b))];
    }
    function paint(c, o, ui) {
        const { x, y, w, h, type, text } = o;
        c.save();
        c.lineWidth = 2;
        c.strokeStyle = '#525978';
        c.fillStyle = o.color || '#ffffff';
        if (type === 'connector') {
            const [a, b, d, e] = line(o);
            c.beginPath();
            c.moveTo(a, b);
            c.lineTo(d, e);
            c.stroke();
            c.save();
            c.translate(d, e);
            c.rotate(Math.atan2(e - b, d - a));
            c.fillStyle = c.strokeStyle;
            c.beginPath();
            c.moveTo(0, 0);
            c.lineTo(-12, -6);
            c.lineTo(-12, 6);
            c.fill();
            c.restore();
        }
        else if (type !== 'text') {
            c.beginPath();
            if (type === 'ellipse')
                c.ellipse(x + w / 2, y + h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2);
            else
                c.roundRect(x, y, w, h, type === 'sticky' ? 3 : 10);
            if (type === 'frame') {
                c.setLineDash([8, 6]);
                c.stroke();
                c.setLineDash([]);
            }
            else if (type === 'sticky') {
                c.shadowColor = '#26254224';
                c.shadowBlur = 9;
                c.shadowOffsetY = 5;
                c.fill();
                c.shadowColor = 'transparent';
            }
            else {
                c.fill();
                c.stroke();
            }
        }
        c.fillStyle = '#252538';
        c.font = type === 'text' ? 'bold 21px system-ui' : '17px system-ui';
        let offset = 24;
        for (const para of (text || '').split('\n')) {
            let row = '';
            for (const word of para.split(' ')) {
                if (row && c.measureText(row + ' ' + word).width > w - 24) {
                    if (offset < h)
                        c.fillText(row, x + 12, y + offset, Math.max(1, w - 24));
                    offset += 23;
                    row = '';
                }
                row += (row ? ' ' : '') + word;
            }
            if (offset < h)
                c.fillText(row, x + 12, y + offset, Math.max(1, w - 24));
            offset += 23;
        }
        if (ui && selected.has(o.id)) {
            c.strokeStyle = c.fillStyle = '#6845ed';
            c.lineWidth = 2 / z;
            c.strokeRect(x, y, w, h);
            c.fillRect(x + w - 5 / z, y + h - 5 / z, 10 / z, 10 / z);
        }
        if (ui && comments.some(m => m.object === o.id)) {
            c.fillStyle = '#6345e9';
            c.beginPath();
            c.arc(x + w, y, 7, 0, 7);
            c.fill();
        }
        c.restore();
    }
    function draw() {
        if (frame)
            return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            const d = devicePixelRatio;
            if (canvas.width !== Math.round(innerWidth * d) || canvas.height !== Math.round(innerHeight * d)) {
                canvas.width = Math.round(innerWidth * d);
                canvas.height = Math.round(innerHeight * d);
                canvas.style.width = innerWidth + 'px';
                canvas.style.height = innerHeight + 'px';
            }
            ctx.resetTransform();
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.setTransform(d * z, 0, 0, d * z, d * ox, d * oy);
            canvas.style.backgroundPosition = ox + 'px ' + oy + 'px';
            canvas.style.backgroundSize = 22 * z + 'px ' + 22 * z + 'px';
            $('#fit').textContent = Math.round(z * 100) + '%';
            for (const o of items()) {
                if (o.type !== 'connector' && ((o.x + o.w) * z + ox < 0 || (o.y + o.h) * z + oy < 0 || o.x * z + ox > innerWidth || o.y * z + oy > innerHeight))
                    continue;
                paint(ctx, o, true);
            }
            for (const p of peers.values()) {
                ctx.fillStyle = '#6042dc';
                ctx.font = 'bold 15px system-ui';
                ctx.fillText('◤ ' + p.name, p.x, p.y);
            }
            // The first Live frame must have a sized, interactive canvas.
            if (online && !painted) {
                painted = true;
                status();
            }
        });
    }
    function zoom(f, x = innerWidth / 2, y = innerHeight / 2) {
        const p = world(x, y);
        z = Math.max(.02, Math.min(5, z * f));
        ox = x - p.x * z;
        oy = y - p.y * z;
        draw();
    }
    function bounds() {
        const list = items();
        if (!list.length)
            return [0, 0, innerWidth, innerHeight];
        const x = Math.min(...list.map(o => o.x)) - 40, y = Math.min(...list.map(o => o.y)) - 40;
        return [x, y, Math.max(...list.map(o => o.x + o.w)) - x + 40, Math.max(...list.map(o => o.y + o.h)) - y + 40];
    }
    function fit() {
        const [x, y, w, h] = bounds();
        z = Math.min(1, (innerWidth - 130) / w, (innerHeight - 190) / h);
        ox = (innerWidth - w * z) / 2 - x * z;
        oy = (innerHeight - h * z) / 2 - y * z;
        draw();
    }
    $('#fit').onclick = fit;
    $('#minus').onclick = () => zoom(.8);
    $('#plus').onclick = () => zoom(1.25);
    canvas.onwheel = e => { e.preventDefault(); zoom(Math.exp(-e.deltaY * .001), e.x, e.y); };
    const tools = ['select', 'pan', ...types];
    function choose(t) {
        tool = t;
        canvas.style.cursor = t === 'pan' ? 'grab' : t === 'select' ? 'default' : 'crosshair';
        Array.from($('#tools').children).forEach((b, i) => b.classList.toggle('active', tools[i] === t));
    }
    tools.forEach((t, i) => {
        if (i > 1 && !edit)
            return;
        const b = button($('#tools'), ['➤', '✥', '◩', '□', '○', 'T', '↗', '⛶'][i], () => choose(t));
        b.title = t;
        b.ariaLabel = t;
    });
    choose('select');
    function hit(p) {
        return items().reverse().find(o => {
            if (o.type === 'connector') {
                const [x, y, a, b] = line(o), dx = a - x, dy = b - y;
                const t = Math.max(0, Math.min(1, ((p.x - x) * dx + (p.y - y) * dy) / (dx * dx + dy * dy || 1)));
                return Math.hypot(x + t * dx - p.x, y + t * dy - p.y) < 9 / z;
            }
            const pad = selected.has(o.id) ? 8 / z : 0;
            return p.x >= o.x - pad && p.x <= o.x + o.w + pad && p.y >= o.y - pad && p.y <= o.y + o.h + pad;
        });
    }
    canvas.onpointerdown = e => {
        canvas.setPointerCapture(e.pointerId);
        const p = world(e.x, e.y), o = hit(p);
        if (tool === 'pan' || e.button === 1) {
            drag = { pan: true, x: e.x - ox, y: e.y - oy };
            return;
        }
        if (tool === 'connector') {
            drag = { link: true, p, o };
            return;
        }
        if (tool !== 'select') {
            const c = make(tool, p.x, p.y, '', tool === 'frame' ? { w: 460, h: 320 } : {});
            change([c]);
            selected = new Set([c.id]);
            choose('select');
            inspect(c.id);
            return;
        }
        if (!o) {
            selected.clear();
            drag = { pan: true, x: e.x - ox, y: e.y - oy };
            draw();
            return;
        }
        if (e.shiftKey && selected.has(o.id))
            selected.delete(o.id);
        else {
            if (!e.shiftKey && !selected.has(o.id))
                selected.clear();
            selected.add(o.id);
        }
        const resize = Math.hypot(o.x + o.w - p.x, o.y + o.h - p.y) < 14 / z;
        if (edit)
            drag = { p, resize, original: [...selected].map(k => ({ ...model.get(k) })) };
        if (mode === 'Comments')
            threads();
        draw();
    };
    let last = 0;
    canvas.onpointermove = e => {
        const p = world(e.x, e.y);
        if (online && Date.now() - last > 100) {
            last = Date.now();
            api('/presence', { peer, ...p }).catch(() => { });
        }
        if (!drag)
            return;
        if (drag.pan) {
            ox = e.x - drag.x;
            oy = e.y - drag.y;
        }
        else if (!drag.link) {
            const x = p.x - drag.p.x, y = p.y - drag.p.y;
            for (const o of drag.original)
                preview.set(o.id, { ...o, ...drag.resize ? { w: Math.max(50, o.w + x), h: Math.max(36, o.h + y) } : { x: o.x + x, y: o.y + y } });
        }
        draw();
    };
    canvas.onpointerup = e => {
        if (drag?.link) {
            const p = world(e.x, e.y), b = hit(p), a = drag.o;
            change([make('connector', drag.p.x, drag.p.y, '', { w: p.x - drag.p.x, h: p.y - drag.p.y, from: a?.id || '', to: b?.id || '' })]);
            choose('select');
        }
        if (preview.size)
            change(Array.from(preview, ([id, { x, y, w, h }]) => ({ id, fields: drag.resize ? { w, h } : { x, y } })));
        drag = null;
        preview.clear();
        draw();
    };
    canvas.onpointercancel = () => { drag = null; preview.clear(); draw(); };
    canvas.ondblclick = e => { const o = hit(world(e.x, e.y)); if (o && edit)
        inspect(o.id); };
    window.onkeydown = e => {
        if (e.target.matches('input,textarea,select'))
            return;
        if (e.key === 'Escape') {
            close();
            choose('select');
        }
        if (e.key === 'Delete' || e.key === 'Backspace')
            remove();
        if ((e.ctrlKey || e.metaKey) && e.key === 'z') {
            e.preventDefault();
            $(e.shiftKey ? '#redo' : '#undo').click();
        }
    };
    function remove() {
        for (const o of model.list())
            if (o.type === 'connector' && (selected.has(o.from) || selected.has(o.to)))
                selected.add(o.id);
        change([...selected].map(id => ({ id, fields: { deleted: true } })));
        selected.clear();
        close();
    }
    const panel = $('#panel');
    function show(name) {
        mode = name;
        $('aside').hidden = false;
        $('h3').textContent = name;
        panel.replaceChildren();
    }
    function close() { mode = ''; $('aside').hidden = true; }
    $('#close').onclick = close;
    function info(text) { const p = document.createElement('p'); p.textContent = text; panel.append(p); return p; }
    function input(placeholder, value = '', tag = 'input') {
        const el = document.createElement(tag);
        el.placeholder = placeholder;
        el.value = value;
        panel.append(el);
        return el;
    }
    function action(label, fn) { return button(panel, label, fn); }
    function inspect(id) {
        const o = model.get(id);
        show('Edit ' + o.type);
        const text = input('Write here…', o.text, 'textarea');
        text.focus();
        text.maxLength = 20000;
        const original = o.text;
        function save() { if (original !== text.value)
            change([{ id, fields: { text: text.value } }]); close(); }
        text.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            save();
        } };
        action('Save', save).className = 'primary';
        if (o.type === 'sticky')
            for (const color of palette) {
                const b = action(' ', () => change([{ id, fields: { color } }]));
                b.style.cssText = 'width:18%;margin-right:2%;background:' + color;
            }
        action('Delete selection', remove);
    }
    $('#share').onclick = () => {
        show('Share board');
        const name = input('Invitee name');
        for (const role of ['editor', 'commenter', 'viewer'])
            action('Create ' + role + ' link', async () => {
                const result = await api('/share', { role, name: name.value });
                const url = location.origin + '/#' + id + '/' + result.token;
                input('', url).select();
                await navigator.clipboard.writeText(url);
                notify('Link copied');
            });
    };
    function addComment(comment) {
        if (comments.some(c => c.id === comment.id)) return;
        comments.push(comment);
        renderComments();
        draw();
    }
    function openThread(m) {
        const o = model.get(m.object);
        if (!o || o.deleted) return notify('This object was deleted.');
        selected = new Set([m.object]);
        choose('select');
        const available = Math.max(160, innerWidth - 350);
        z = Math.max(.02, Math.min(1.25, available / (Math.abs(o.w) + 100), (innerHeight - 160) / (Math.abs(o.h) + 80)));
        ox = available / 2 + 30 - (o.x + o.w / 2) * z;
        oy = innerHeight / 2 - (o.y + o.h / 2) * z;
        threads();
        draw();
        const target = document.getElementById('comment-' + m.id);
        target?.scrollIntoView({ block: 'nearest' });
        target?.focus({ preventScroll: true });
    }
    function renderComments() {
        const list = $('#commentList');
        if (!list) return;
        const object = list.dataset.object;
        list.replaceChildren();
        for (const m of comments.filter(c => !object || c.object === object))
            button(list, m.author + ' · ' + m.text, () => openThread(m)).id = 'comment-' + m.id;
    }
    function threads() {
        show('Comments');
        $('#threads').textContent = 'Comments';
        const object = [...selected][0];
        info(object ? 'Selected object · use @name to mention' : 'Select an object to start a thread');
        if (object)
            action('Show all', () => { selected.clear(); threads(); draw(); });
        const list = document.createElement('div');
        list.id = 'commentList';
        list.dataset.object = object || '';
        panel.append(list);
        renderComments();
        if (object && user.role !== 'viewer') {
            const text = input('Add a comment');
            const post = action('Post', async () => {
                const message = text.value.trim();
                if (!message || post.disabled) return;
                if (!online || pending.some(op => op.id === object))
                    return notify('Wait for Live, then post again. Your draft is still here.');
                if (!model.get(object)?.type || model.get(object).deleted)
                    return notify('This object is no longer available. Select another object.');
                post.disabled = text.disabled = true;
                try {
                    addComment(await api('/comments', { object, text: message }));
                    text.value = '';
                    notify('Comment posted');
                } catch (error) {
                    notify(error.message.includes('(400)') ? 'Could not find this object on the server. Check that it has synced.' : error.message);
                } finally {
                    text.disabled = false;
                    post.disabled = !text.value.trim();
                    text.focus();
                }
            });
            post.disabled = true;
            text.oninput = () => post.disabled = !text.value.trim();
            text.onkeydown = e => {
                if (e.key === 'Enter' && !e.isComposing) post.click();
            };
        }
    }
    $('#threads').onclick = threads;
    $('#history').onclick = async () => {
        show('Version history');
        if (edit)
            action('＋ Save version', async () => { await api('/versions', {}); $('#history').click(); });
        for (const v of await api('/versions'))
            action(v.label + ' · ' + new Date(v.time).toLocaleString(), async () => {
                if (edit && confirm('Restore this version for everyone?')) {
                    await api('/restore/' + v.id, {});
                    close();
                    fit();
                }
            });
    };
    $('#ai').hidden = !edit;
    $('#ai').onclick = () => {
        show('✦ Facilitator');
        info(user.ai ? 'Sends content to ' + (user.provider === 'gemini' ? 'Gemini' : 'OpenAI') + ' · ' + user.model : 'Local demo · keyword and template rules');
        action('Cluster selected stickies', () => run('cluster'));
        const prompt = input('Describe a system', 'Draw a URL shortener', 'textarea');
        action('Create diagram', () => run('diagram', prompt.value));
        action('Summarize & list actions', () => run('summary'));
        if (user.ai) action('Critique system design', () => run('critique'));
    };
    async function run(task, prompt) {
        if (pending.length || !online)
            return notify('Wait for Live before running');
        const ids = [...selected];
        if (task === 'cluster' && !ids.some(id => model.get(id)?.type === 'sticky' && model.get(id).text))
            return notify('Select sticky notes with text first');
        show('✦ Facilitator');
        info('Reading board…');
        const progress = info('Generating ' + task + '…');
        let result;
        try {
            result = await api('/ai', { task, prompt, ids });
            if (result.error) throw Error(result.error);
        } catch (error) {
            progress.textContent = error.message;
            if (progress.isConnected) action('Back to facilitator', () => $('#ai').click());
            return;
        }
        const source = result.provider === 'gemini' ? 'Gemini' : result.provider === 'openai' ? 'OpenAI' : 'Local demo';
        if (task === 'critique') {
            result.comments.forEach(addComment);
            if (result.comments.length) openThread(result.comments[0]);
            else close();
            notify(source + ' · ' + result.comments.length + ' design comments added');
            return;
        }
        progress.textContent = 'Placing results…';
        const changes = [];
        const [left, top, width] = bounds();
        const x = items().length ? left + width : 100, y = items().length ? top + 40 : 120;
        if (task === 'cluster') {
            result.groups.forEach(({ label, ids: members }, i) => {
                const col = x + i * 235;
                changes.push(make('text', col, y, label, { w: 220, h: 70 }));
                members.filter(k => ids.includes(k) && model.get(k)?.type === 'sticky').forEach((id, j) => changes.push({ id, fields: { x: col, y: y + 80 + j * 160, color: palette[i % 5] } }));
            });
        }
        else if (task === 'diagram') {
            const nodes = result.nodes.map((name, i) => make('rect', x + (i % 3) * 260, y + Math.floor(i / 3) * 180, name, { h: 84, color: palette[i % 5] }));
            for (const [a, b] of result.edges)
                if (nodes[a] && nodes[b])
                    changes.push(make('connector', x, y, '', { from: nodes[a].id, to: nodes[b].id }));
            changes.push(...nodes);
        }
        else {
            const text = 'Board summary\n' + result.summary + '\n\nNext steps\n' + result.actions.map(a => '• ' + a).join('\n');
            changes.push(make('sticky', x, y, text, { w: 440, h: Math.max(320, 26 * (8 + result.actions.length + Math.ceil(text.length / 40))), color: palette[2] }));
        }
        change(changes);
        selected.clear();
        close();
        fit();
        notify(result.fallback ? 'AI quota reached · Local demo result added · Undo to revert' : source + ' · Added to board · Undo to revert');
    }
    $('#more').onclick = () => {
        show('Board tools');
        if (edit) {
            for (const [name, labels] of [['Retrospective', ['Keep', 'Stop', 'Start']], ['User journey', ['Discover', 'Explore', 'Choose', 'Return']]]) {
                action(name, () => {
                    const p = center(), changes = [];
                    labels.forEach((label, i) => {
                        const x = p.x - 340 + i * 230;
                        changes.push(make('frame', x, p.y - 120, label, { w: 220, h: 210 }), make('sticky', x + 20, p.y - 70, '', { color: palette[i] }));
                    });
                    change(changes);
                    close();
                    fit();
                });
            }
            const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
            if (Speech)
                action('Voice to sticky', () => {
                    const recognition = new Speech();
                    recognition.onresult = e => { const p = center(); change([make('sticky', p.x, p.y, e.results[0][0].transcript)]); };
                    recognition.onerror = e => notify(e.error);
                    recognition.start();
                    notify('Listening…');
                });
        }
        for (const ext of ['PNG', 'SVG', 'PDF'])
            action('Export ' + ext, () => exportBoard(ext));
        action('Fit board', () => { close(); fit(); });
    };
    function exportBoard(ext) {
        const [x, y, w, h] = bounds(), scale = Math.min(2, 8000 / w, 8000 / h);
        const out = document.createElement('canvas');
        out.width = w * scale;
        out.height = h * scale;
        const c = out.getContext('2d');
        c.scale(scale, scale);
        c.fillStyle = 'white';
        c.fillRect(0, 0, w, h);
        c.translate(-x, -y);
        for (const o of items())
            paint(c, o, false);
        const a = document.createElement('a');
        a.download = 'Mirro.' + ext.toLowerCase();
        a.href = out.toDataURL();
        if (ext === 'PDF') {
            const win = window.open();
            if (!win)
                return notify('Allow pop-ups to print');
            const img = win.document.createElement('img');
            img.style = 'max-width:100%;max-height:95vh';
            img.onload = () => win.print();
            img.src = a.href;
            win.document.body.append(img);
            return;
        }
        if (ext === 'SVG') {
            const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + out.width + '" height="' + out.height + '"><image width="100%" height="100%" href="' + a.href + '"/></svg>';
            a.href = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
        }
        a.click();
    }
    window.onresize = draw;
    setInterval(() => { for (const [k, p] of peers)
        if (Date.now() - p.time > 12000) {
            peers.delete(k);
            draw();
        } }, 3000);
    draw();
    connect();
}
