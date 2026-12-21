import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Board } from './public/model.js';
test('field registers converge despite duplicate and reordered delivery', () => {
    const a = new Board(), b = new Board();
    const one = { id: 'note', fields: { x: 10, text: 'alpha' }, t: [1, 'a'] };
    const two = { id: 'note', fields: { text: 'beta' }, t: [1, 'b'] };
    a.apply([one, two, one]);
    b.apply([two, one]);
    assert.deepEqual(a.get('note'), b.get('note'));
    assert.equal(a.get('note').text, 'beta');
    assert.equal(a.get('note').x, 10);
});
test('roles, concurrent writes, worker, compaction, restart and restore', async (t) => {
    const folder = mkdtempSync(join(tmpdir(), 'mirro-'));
    let proc, url;
    async function start() {
        proc = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, DB: join(folder, 'test.sqlite'), PORT: '0', ENABLE_EVAL: 'true', OPENAI_API_KEY: '' }, stdio: ['ignore', 'pipe', 'inherit'] });
        const [line] = await once(proc.stdout, 'data');
        url = 'http://127.0.0.1:' + String(line).trim().split(' ').at(-1);
    }
    async function stop() { if (proc?.exitCode === null && !proc.killed) {
        proc.kill();
        await once(proc, 'exit');
    } }
    t.after(async () => { await stop(); rmSync(folder, { recursive: true, force: true }); });
    await start();
    const s = await fetch(url + '/api/eval/session', { method: 'POST' }).then(r => r.json());
    async function request(path, body, role = 'owner', method = body ? 'POST' : 'GET', code = 200) {
        const response = await fetch(url + '/api/boards/' + s.board_id + path, { method, headers: { Authorization: 'Bearer ' + s[role + '_token'] }, body: body ? JSON.stringify(body) : undefined });
        assert.equal(response.status, code, path + ' ' + role);
        return response.headers.get('content-type')?.includes('json') ? response.json() : null;
    }
    for (const role of ['commenter', 'viewer']) {
        await request('/objects', { type: 'rect' }, role, 'POST', 403);
        await request('/sync', { ops: [] }, role, 'POST', 403);
        await request('/objects/presence', { text: 'bad' }, role, 'PATCH', 403);
    }
    await request('/share', { role: 'editor' }, 'editor', 'POST', 403);
    await request('/comments', {}, 'viewer', 'POST', 403);
    const { id } = await request('/objects', { type: 'sticky', text: 'Fix speed' });
    await request('/comments', { object: id, text: '@Owner review' }, 'commenter');
    assert.equal((await request('/comments', null, 'viewer')).length, 1);
    await request('/versions', {}, 'owner', 'POST', 201);
    const editors = await Promise.all(Array.from({ length: 10 }, (_, i) => request('/share', { role: 'editor', name: 'editor' + i })));
    await Promise.all(editors.map(async ({ token }, i) => {
        s[i + '_token'] = token;
        for (let j = 0; j < 10; j++)
            await request('/objects', { type: 'rect', x: i, y: j }, i);
    }));
    await Promise.all([{ x: 12 }, { text: 'Fix error' }].map(fields => request('/objects/' + id, fields, 'editor', 'PATCH')));
    await stop();
    await start();
    const { objects } = await request('/objects');
    assert.equal(objects.length, 101);
    assert.equal(objects[0].x, 12);
    assert.equal(objects[0].text, 'Fix error');
    for (const task of ['diagram', 'summary', 'cluster']) {
        const result = await request('/ai', { task, ids: [id], prompt: 'URL shortener' });
        assert.ok(result.nodes || result.groups || result.actions);
    }
    const [version] = await request('/versions');
    await request('/restore/' + version.id, {}, 'owner', 'POST', 204);
    assert.equal((await request('/objects')).objects.length, 1);
});
