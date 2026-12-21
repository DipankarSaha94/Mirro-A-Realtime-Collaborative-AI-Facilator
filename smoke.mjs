import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const url = process.env.BASE_URL || 'http://localhost:3107';
try {
    const p = await browser.newPage();
    p.setDefaultTimeout(5000);
    p.on('pageerror', console.log);
    p.on('console', msg => console.log(msg.text()));
    await p.goto(url);
    await p.fill('[name=name]', 'user' + Date.now());
    await p.fill('[name=password]', 'demo-password');
    await p.click('[value=register]');
    p.on('dialog', d => d.accept(d.defaultValue()));
    await p.click('#newBoard');
    await p.waitForSelector('text=● Live');
    await p.click('[title=sticky]');
    await p.mouse.click(300, 260);
    await p.fill('textarea', 'Fix login speed');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(400);
    await p.click('#ai');
    await p.click('text=Create diagram');
    await p.waitForSelector('text=Added to board');
    await p.click('#undo');
    await p.waitForTimeout(400);
    const [board, owner] = p.url().split('#')[1].split('/');
    async function count() {
        const response = await fetch(url + '/api/boards/' + board + '/objects', { headers: { Authorization: 'Bearer ' + owner } });
        return (await response.json()).objects.length;
    }
    assert.equal(await count(), 1);
    await p.click('#redo');
    await p.waitForTimeout(400);
    assert.ok(await count() > 1);
    console.log('Registration, create, sticky, diagram OK');
    await p.close();
    const session = await fetch(url + '/api/eval/session', { method: 'POST' }).then(r => r.json());
    const base = url + '/api/boards/' + session.board_id;
    const headers = { Authorization: 'Bearer ' + session.owner_token };
    const ops = Array.from({ length: 2000 }, (_, i) => ({ id: String(i), t: [i + 1, 'seed'], fields: { type: 'sticky', x: 150 + i % 50 * 200, y: 150 + Math.floor(i / 50) * 150, w: 180, h: 130, text: 'Item ' + i, deleted: false } }));
    assert.equal((await fetch(base + '/sync', { method: 'POST', headers, body: JSON.stringify({ ops }) })).status, 204);
    const pages = await Promise.all(Array.from({ length: 6 }, () => browser.newPage()));
    await Promise.all(pages.map(async (page, i) => {
        page.setDefaultTimeout(8000);
        page.on('pageerror', console.log);
        const start = Date.now();
        await page.goto(url + '/#' + session.board_id + '/' + session.editor_token);
        await page.waitForSelector('text=● Live');
        await page.mouse.dblclick(190 + i * 200, 190);
        await page.waitForSelector('textarea');
        console.log('interactive ms', Date.now() - start);
        if (i === 0)
            await page.context().setOffline(true);
        await page.fill('textarea', 'Browser ' + i);
        await page.keyboard.press('Enter');
    }));
    await fetch(base + '/objects/0', { method: 'PATCH', headers, body: JSON.stringify({ x: 120 }) });
    await pages[0].context().setOffline(false);
    await new Promise(r => setTimeout(r, 3500));
    const { objects } = await fetch(base + '/objects', { headers }).then(r => r.json());
    assert.equal(objects[0].x, 120);
    for (let i = 0; i < 6; i++)
        assert.equal(objects[i].text, 'Browser ' + i);
    console.log('Six editors and offline replay passed');
}
finally {
    await browser.close();
}
