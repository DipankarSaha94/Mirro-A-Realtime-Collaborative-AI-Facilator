import { orderScene, box, bounds as sceneBounds, onLine, layoutGraph, drawParts, primitives } from './drawing.js';
import { Board, types } from './model.js';
import { createInbox } from './notifications.js';
const $ = s => document.querySelector(s), uid = () => crypto.randomUUID();
const [id, link] = location.hash.slice(1).split('/');
const session = localStorage.session;
const key = link || session;
function leave(reason) {
    if (!link && reason === 'signed-out' && localStorage.session === session) delete localStorage.session;
    sessionStorage.notice = reason === 'signed-out' ? 'Session ended. Sign in again.' : 'Board access is no longer available.';
    history.replaceState(null,'','/');
    location.reload();
}
if (session) window.addEventListener('storage', event => {
    if (!link && event.key === 'session' && event.newValue !== session) location.reload();
});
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

async function api(path, body, token = key || session, signal) {
    const r = await fetch(path.startsWith('/api') ? path : base + path, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
    if (r.status === 401 && session && !link) leave('signed-out');
    if (r.status === 504) throw Error('Generation timed out. Try a shorter prompt or fewer notes.');
    if (r.status === 429) {
        const seconds = Number(r.headers.get('Retry-After')) || 60;
        throw Error('AI request limit reached. Try again in ' + (seconds < 60 ? seconds + ' seconds.' : Math.ceil(seconds / 60) + ' minutes.'));
    }
    if (!r.ok)
        throw Error(({ 401: 'Sign in again', 403: 'Permission denied', 404: 'Registered user or membership not found', 409: 'Username already taken', 502: 'Check AI provider settings' })[r.status] || 'Request failed (' + r.status + ')');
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

if (sessionStorage.notice) {
    notify(sessionStorage.notice);
    delete sessionStorage.notice;
}
if (!id || !key) {
    if (session) {
        const { dashboard } = await import('./dashboard.js');
        await dashboard(api,notify);
    } else {
        $('#auth').hidden = false;
        $('#auth').onsubmit = async e => {
            e.preventDefault();
            localStorage.session = (await api('/api/' + e.submitter.value, Object.fromEntries(new FormData(e.target)))).token;
            location.reload();
        };
    }
} else start();

async function* messages(response) {
    if (response?.status === 403) {
        leave('removed');
        return;
    }
    if (!response?.ok) throw Error('Board connection failed');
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
    const cache = 'board:' + id + ':' + (link || session.slice(0,16));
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
    let pending = edit ? JSON.parse(localStorage[pendingKey] || '[]') : [], online = false, sending = false, comments = [];
    if (!initial && localStorage[cache + 'rows'])
        model.load(JSON.parse(localStorage[cache + 'rows']));
    model.apply(pending);
    let cacheTimer;
    const geometry = new WeakMap();
    let scene, connections = 0;
    function refresh() {
        scene = null;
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
        if (mode === 'Board statistics') renderStats();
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
        if (Number.isInteger(msg.connections)) {
            connections = msg.connections;
            draw();
        }
        if (msg.accessChanged === 'role' || (msg.user && msg.user.role !== user.role)) {
            location.reload();
            return;
        }
        if (msg.accessChanged) {
            localStorage.removeItem(cache);
            localStorage.removeItem(cache + 'rows');
            leave(msg.accessChanged);
            return;
        }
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
            connections = 0;
            draw();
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
        if (preview.size) return orderScene(model.list().map(o=>current(o.id)),current);
        return scene ??= orderScene(model.list(),current);
    }
    function make(type, x, y, text = '', extra = {}) {
        return { id: uid(), fields: { type, x, y, w: 180, h: type === 'text' ? 54 : 130, color: type === 'sticky' ? palette[0] : '', text, deleted: false, ...extra } };
    }
    function paint(c,o,ui) {
        const [x,y,w,h]=box(o);
        c.save();
        const signature = [o.text,o.color,o.x,o.y,o.w,o.h,o.type,o.diagram];
        let cached=geometry.get(o);
        if (!cached || signature.some((value,i)=>value!==cached.signature[i])) {
            cached={signature,parts:primitives(o,c)};
            geometry.set(o,cached);
        }
        drawParts(c,cached.parts);
        if (ui && selected.has(o.id)) {
            c.setLineDash([]);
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
            if (mode === 'Board statistics') renderStats();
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
        return sceneBounds(items());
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
                return onLine(o.points,p,9/z);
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
    const keys = {v:'select',h:'pan',s:'sticky',r:'rect',e:'ellipse',t:'text',c:'connector',f:'frame'};
    function shortcuts() {
        show('Keyboard shortcuts');
        const rows=[['?','Show shortcuts'],['I','Board statistics'],['V','Select'],['H','Pan'],['0','Fit board'],['+ / −','Zoom'],['Shift + click','Select multiple'],['Esc','Close panel']];
        if (edit) rows.push(['S','Sticky note'],['R / E','Rectangle / ellipse'],['T','Text'],['C / F','Connector / frame'],['Double-click','Edit text'],['Del','Delete selection'],['Ctrl / ⌘ + Z','Undo'],['Ctrl / ⌘ + Shift + Z','Redo']);
        for (const [key,label] of rows) {
            const row=document.createElement('div'), k=document.createElement('kbd');
            row.className='statRow';k.textContent=key;row.append(label,k);panel.append(row);
        }
    }
    function statistics() {
        show('Board statistics');
        renderStats();
    }
    function renderStats() {
        const list=items(), counts=new Map();
        for(const o of list) counts.set(o.type,(counts.get(o.type)||0)+1);
        const rows=[['Objects',list.length],['Selected',list.filter(o=>selected.has(o.id)).length],
            ['Connected tabs',connections],['Comments',comments.length],['Pending edits',pending.length],
            ['Connection',online?'Live':'Offline'],['Zoom',Math.round(z*100)+'%'],
            ...types.map((type,i)=>[['Sticky notes','Rectangles','Ellipses','Text','Connectors','Frames'][i],counts.get(type)||0])];
        rows.forEach(([label,value],i)=>{
            let row=panel.children[i];
            if (!row) {
                row=document.createElement('div');row.className='statRow';
                row.append(label,document.createElement('b'));panel.append(row);
            }
            if(row.lastChild.textContent!==String(value)) row.lastChild.textContent=value;
        });
    }
    $('#help').onclick=shortcuts;
    $('#stats').onclick=statistics;
    window.onkeydown = e => {
        if ($('#manage').open || e.isComposing || e.altKey) return;
        if (e.key === 'Escape') { close(); choose('select'); return; }
        if (e.target.matches('input,textarea,select,[contenteditable]')) return;
        const key=e.key.toLowerCase();
        if (e.ctrlKey || e.metaKey) {
            if (edit && (key==='z' || key==='y')) {
                e.preventDefault();
                $(e.shiftKey || key==='y'?'#redo':'#undo').click();
            }
            return;
        }
        if (key==='?') shortcuts();
        else if (key==='i') statistics();
        else if (key==='0') fit();
        else if (key==='+' || key==='=') zoom(1.25);
        else if (key==='-') zoom(.8);
        else if (edit && ['delete','backspace'].includes(key)) { e.preventDefault(); remove(); }
        else if (Object.hasOwn(keys,key) && (edit || ['v','h'].includes(key))) choose(keys[key]);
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
        action('Manage members', async () => {
            const { manage } = await import('./dashboard.js');
            manage(api,{ board:id, owner:user.name, title:user.title });
        }).className = 'primary';
        info('Guest links work without signing in. Anyone with the link has its permissions.');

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
    let job=null, lastPrompt='Draw a URL shortener';
    $('#ai').hidden = !edit;
    $('#ai').onclick = () => {
        if (job) return presentJob(job);
        show('✦ Facilitator');
        info(user.ai ? 'Sends content to ' + (user.provider === 'gemini' ? 'Gemini' : 'OpenAI') + ' · ' + user.model : 'Local demo · keyword and template rules');
        action('Cluster selected stickies', () => run('cluster'));
        const prompt = input('Describe a system',lastPrompt,'textarea');
        prompt.maxLength=4000;
        prompt.oninput=()=>lastPrompt=prompt.value;
        action('Create diagram', () => run('diagram', prompt.value));
        action('Summarize & list actions', () => run('summary'));
        if (user.ai) action('Critique system design', () => run('critique'));
    };
    const tasks = {diagram:'Architecture diagram',summary:'Board summary',cluster:'Sticky note themes',critique:'Design review'};
    function presentJob(work) {
        show(tasks[work.task]);
        const meter=document.createElement('progress');
        meter.setAttribute('aria-label','Generating result');
        panel.append(meter);
        work.label=info('Preparing input…');
        work.label.role='status';
        info('You can close this panel and keep working.');
        if (work.task!=='critique') action('Cancel generation',()=>work.controller.abort());
        const update=()=>{
            const elapsed=Math.floor((Date.now()-work.started)/1000);
            const source=user.ai?user.model:'Local demo';
            work.label.textContent=work.stage+' · '+source+' · '+elapsed+'s';
            $('#ai').textContent='✦ Working · '+elapsed+'s';
        };
        clearInterval(work.timer);
        update();
        work.timer=setInterval(update,1000);
    }
    async function run(task,prompt,ids=[...selected]) {
        if(job) return presentJob(job);
        if(pending.length || !online) return notify('Wait for Live before running');
        if(task==='diagram' && !prompt?.trim()) return notify('Describe the system first.');
        if(task==='cluster' && !ids.some(id=>model.get(id)?.type==='sticky' && !model.get(id)?.deleted && model.get(id).text?.trim()))
            return notify('Select sticky notes with text first');
        const work=job={task,controller:new AbortController(),started:Date.now(),stage:'Preparing input'};
        presentJob(work);
        try {
            work.stage='Generating';
            const result=await api('/ai',{task,prompt,ids},key,work.controller.signal);
            if(result.error) throw Error(result.error);
            work.stage='Applying result';
            work.label.textContent='Applying result…';
            await new Promise(resolve=>setTimeout(resolve,0));
            work.controller.signal.throwIfAborted();
            placeResult(result,task,ids,work.label.isConnected && !$('aside').hidden);
        } catch(error) {
            const visible=work.label.isConnected && !$('aside').hidden;
            if(error.name==='AbortError') {
                if(visible) close();
                notify('Generation cancelled');
                return;
            }
            const reason=error instanceof TypeError?'Connection interrupted. Check your network and try again.':error.message;
            if (visible) {
                show('Generation failed');
                info(reason).role='alert';
                action('Try again',()=>run(task,prompt,ids)).className='primary';
                action('Back to facilitator',()=>$('#ai').click());
            } else notify(reason);
        } finally {
            clearInterval(work.timer);
            $('#ai').textContent='✦ Facilitate';
            job=null;
        }
    }
    function placeResult(result,task,ids,visible) {
        const source = result.provider === 'gemini' ? 'Gemini' : result.provider === 'openai' ? 'OpenAI' : 'Local demo';
        if (task === 'critique') {
            result.comments.forEach(addComment);
            if (visible && result.comments.length) openThread(result.comments[0]);
            else if (visible) close();
            notify(source + ' · ' + result.comments.length + ' design comments added');
            return;
        }

        const changes = [];
        const [left, top, width] = bounds();
        const x = items().length ? left + width + 50 : 100, y = items().length ? top + 40 : 120;
        if (task === 'cluster') {
            result.groups.forEach(({ label, ids: members }, i) => {
                const col = x + i * 235;
                changes.push(make('text', col, y, label, { w: 220, h: 70 }));
                members.filter(k => ids.includes(k) && model.get(k)?.type === 'sticky' && !model.get(k)?.deleted).forEach((id, j) => changes.push({ id, fields: { x: col, y: y + 80 + j * 160, color: palette[i % 5] } }));
            });
        }
        else if (task === 'diagram') {
            const diagram = uid();
            const {vertices,edges} = layoutGraph(result.nodes,result.edges);
            const nodes=vertices.map(v=>make('rect',x+v.x,y+v.y,v.label,{w:210,h:88,diagram}));
            for (const [a,b] of edges) {
                const start=nodes[a].fields,end=nodes[b].fields;
                changes.push(make('connector',start.x,start.y,'',{
                    w:end.x-start.x,h:end.y-start.y,from:nodes[a].id,to:nodes[b].id,diagram
                }));
            }
            changes.push(...nodes);
        }
        else {
            const text = 'Board summary\n' + result.summary + '\n\nNext steps\n' + result.actions.map(a => '• ' + a).join('\n');
            changes.push(make('sticky', x, y, text, { w: 440, h: Math.max(320, 26 * (8 + result.actions.length + Math.ceil(text.length / 40))), color: palette[2] }));
        }
        change(changes);
        if (visible) { selected.clear(); close(); fit(); }
        notify(result.fallback ? 'AI quota reached · Local demo result added · Undo to revert' : source + ' · Added to board · Undo to revert');
    }
    $('#more').onclick = () => {
        show('Board tools');
        if (edit) {
            for (const [name, labels] of [['Retrospective', ['Keep', 'Stop', 'Start']], ['User journey', ['Discover', 'Explore', 'Choose', 'Return']]]) {
                action(name, () => {
                    const [left,top,,height] = bounds(), changes = [];
                    const start = items().length ? left + 40 : center().x - labels.length * 120;
                    const row = items().length ? top + height + 40 : center().y - 105;
                    labels.forEach((label, i) => {
                        const x = start + i * 240;
                        changes.push(make('frame', x, row, label, { w: 220, h: 210 }), make('sticky', x + 20, row + 50, '', { color: palette[i] }));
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
        action('Board statistics',statistics);
        action('Keyboard shortcuts   ?',shortcuts);
        action('Fit board', () => { close(); fit(); });
        const scope=input('', '', 'select');
        scope.setAttribute('aria-label','Export area');
        scope.add(new Option('Whole board','all'));
        if (selected.size) scope.add(new Option('Selection only','selected'));
        for (const ext of ['PNG','SVG','PDF']) action('Export '+ext,()=>exportBoard(ext,scope.value));
        if (model.list().some(o=>o.type==='frame')) action('PDF · One page per frame',()=>exportBoard('PDF','frames'));
    };
    async function exportBoard(ext,scope) {
        const list=items().filter(o=>scope!=='selected' || selected.has(o.id) ||
            (o.type==='connector' && selected.has(o.from) && selected.has(o.to)));
        if (!list.length) return notify('Add or select an object before exporting.');
        if (ext!=='PNG') {
            try {
                const {exportVector}=await import('./export.js');
                await exportVector(ext,list,user.title,scope==='frames',notify);
            } catch (error) {
                notify('Export failed. '+error.message);
            }
            return;
        }
        const [x, y, w, h] = sceneBounds(list), scale = Math.min(2, 8000 / w, 8000 / h);
        const out = document.createElement('canvas');
        out.width = w * scale;
        out.height = h * scale;
        const c = out.getContext('2d');
        c.scale(scale, scale);
        c.fillStyle = 'white';
        c.fillRect(0, 0, w, h);
        c.translate(-x, -y);
        for (const o of list) paint(c,o,false);
        out.toBlob(blob=>{
            if (!blob) return notify('PNG too large. Export a selection instead.');
            const a=document.createElement('a');
            a.download='Mirro.png';
            a.href=URL.createObjectURL(blob);
            a.click();
            setTimeout(()=>URL.revokeObjectURL(a.href),30000);
        });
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
