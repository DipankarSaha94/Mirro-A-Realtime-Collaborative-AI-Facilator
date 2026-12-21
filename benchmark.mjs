import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const count = 2000;
const target = 2000;
const require = createRequire(import.meta.url);

function getChromium() {
    const bundled = join(homedir(), '.cache', 'codex-runtimes', 'codex-primary-runtime',
        'dependencies', 'node', 'node_modules', 'playwright');
    for (const name of [process.env.PLAYWRIGHT_PATH, 'playwright', bundled].filter(Boolean)) {
        try {
            return require(name).chromium;
        } catch (error) {
            if (error.code !== 'MODULE_NOT_FOUND') throw error;
        }
    }
    throw Error('Install Playwright with npm install --no-save --package-lock=false playwright and use an installed Chrome browser.');
}

function makeBoard() {
    const colors = ['#ffeb94', '#d6cbff', '#acf1cf', '#ffcec0', '#c0e4ff'];
    return Array.from({ length: count }, (_, i) => ({
        id: String(i), t: [i + 1, 'benchmark'],
        fields: {
            type: 'sticky', text: 'Item ' + i, color: colors[i % colors.length],
            x: 150 + (i % 50) * 200, y: 150 + Math.floor(i / 50) * 150,
            w: 180, h: 130, deleted: false
        }
    }));
}

async function prepare(api, origin) {
    const session = await api.post(origin + '/api/eval/session');
    if (session.status() === 404) throw Error('Evaluation routes unavailable. Start the server with ENABLE_EVAL=true.');
    if (!session.ok()) throw Error('Session creation returned HTTP ' + session.status());
    const { board_id, owner_token, editor_token } = await session.json();
    if (!board_id || !owner_token || !editor_token) throw Error('Invalid evaluation session.');
    const base = origin + '/api/boards/' + board_id;
    const headers = { Authorization: 'Bearer ' + owner_token };
    const ops = makeBoard();
    const start = performance.now();
    const seed = await api.post(base + '/sync', { headers, data: { ops } });
    if (!seed.ok()) throw Error('Board setup returned HTTP ' + seed.status());
    const read = performance.now();
    const response = await api.get(base + '/objects', { headers });
    if (!response.ok()) throw Error('Object verification returned HTTP ' + response.status());
    const { objects } = await response.json();
    const end = performance.now();
    const ids = new Set(objects.map(o => o.id));
    if (objects.length !== count || !ops.every(op => ids.has(op.id)))
        throw Error('Expected 2,000 unique objects. Received ' + ids.size + ' unique IDs.');
    console.log('Objects verified: ' + ids.size + ' / ' + count);
    console.log('Seed: ' + Math.round(read - start) + ' ms   GET /objects + JSON: ' + Math.round(end - read) + ' ms');
    return origin + '/#' + board_id + '/' + editor_token;
}

async function measure(page, url, index) {
    page.setDefaultTimeout(30000);
    const start = performance.now();
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#status')?.textContent.includes('Live'));
    const live = performance.now() - start;
    await page.mouse.dblclick(190 + index * 200, 190);
    await page.waitForFunction(expected => {
        const field = document.querySelector('#panel textarea');
        return field && field.value === expected && !field.disabled && !field.readOnly && field.offsetWidth > 0;
    }, 'Item ' + index);
    const elapsed = performance.now() - start;
    return { browser: index + 1, liveMs: Math.round(live), editableMs: Math.round(elapsed), result: elapsed < target ? 'PASS' : 'FAIL' };
}

async function main() {
    const { values } = parseArgs({ options: {
        live: { type: 'boolean' }, clients: { type: 'string', default: '1' },
        'show-link': { type: 'boolean' }, help: { type: 'boolean' }
    } });
    if (values.help) {
        console.log('npm run benchmark -- [--live] [--clients=1..6] [--show-link]');
        return;
    }
    const clients = Number(values.clients);
    if (!Number.isInteger(clients) || clients < 1 || clients > 6) throw Error('Use --clients=1 through --clients=6.');
    const origin = new URL(values.live ? 'https://mirro-ai.alwaysdata.net' : process.env.BASE_URL || 'http://localhost:3000').origin;
    console.log('Mirro benchmark | ' + origin + ' | ' + clients + ' browser(s) | target < ' + target + ' ms');
    const browser = await getChromium().launch({ channel: 'chrome', headless: true });
    try {
        const setup = await browser.newContext();
        const url = await prepare(setup.request, origin);
        await setup.close();
        if (values['show-link']) console.log('Private editor link (keep out of screenshots): ' + url);
        // Create clean contexts before starting the timer. All navigate concurrently.
        const pages = await Promise.all(Array.from({ length: clients }, () => browser.newPage({ viewport: { width: 1366, height: 768 } })));
        const rows = await Promise.all(pages.map((page, index) => measure(page, url, index)));
        console.table(rows);
        const passed = rows.filter(row => row.result === 'PASS').length;
        console.log((passed === clients ? 'PASS' : 'FAIL') + ' | ' + passed + '/' + clients + ' opened an editable sticky in under 2 seconds.');
        if (passed !== clients) process.exitCode = 1;
    } finally {
        await browser.close();
    }
}

main().catch(error => {
    const message = error.message.replace(/[0-9a-f]{64}/gi, '[private]').split('\n')[0];
    console.error('Benchmark error: ' + message);
    if (message.includes('ECONNREFUSED')) console.error('Start Mirro in another terminal or use --live.');
    process.exitCode = 2;
});
