// Exercise the published Round 2 contract independently of the app's constants.
// This creates one isolated evaluation board. Never print its access links.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {homedir} from 'node:os';
const require = createRequire(import.meta.url);
const bundled = join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const {chromium} = require(process.env.PLAYWRIGHT_PATH || (()=>{
    try { return require.resolve('playwright'); } catch { return bundled; }
})());
const base = new URL(process.env.BASE_URL || 'http://localhost:3000').origin;
const browser = await chromium.launch({channel:'chrome'});
const roles = ['owner','editor','commenter','viewer'];
const types = ['sticky','rect','ellipse','text','connector','frame'];
let stage = 'clean browser';
try {
    const context = await browser.newContext();
    const homePage = await context.newPage();
    const api = context.request;
    assert.equal((await context.cookies()).length,0);
    const home = await homePage.goto(base,{waitUntil:'domcontentloaded',timeout:60000});
    assert.equal(home.status(),200);
    for (const button of ['register','login']) await homePage.waitForSelector('#auth [value='+button+']');
    assert.ok(await homePage.evaluate(()=>document.styleSheets.length > 0));
    await homePage.close();
    const page = await context.newPage();
    stage = 'POST /api/eval/session';
    const session = await api.post(base+'/api/eval/session');
    assert.equal(session.status(),200);
    const s = await session.json();
    assert.deepEqual(Object.keys(s).sort(),['board_id',...roles.map(r=>r+'_token')].sort());
    assert.ok(s.board_id && roles.every(r=>s[r+'_token']));
    assert.equal(new Set(roles.map(r=>s[r+'_token'])).size,4);
    const url = base+'/api/boards/'+s.board_id+'/objects';
    const options = (role,data)=>({headers:{Authorization:'Bearer '+s[role+'_token']},data});
    for (const role of roles) {
        stage = role+' board';
        const view = role==='owner' ? page : await browser.newPage();
        await view.goto(base+'/#'+s.board_id+'/'+s[role+'_token'],{waitUntil:'domcontentloaded'});
        await view.waitForSelector('#status:text("Live")');
        const tools = await view.locator('#tools button').evaluateAll(buttons=>buttons.map(b=>b.title));
        const editable = role==='owner' || role==='editor';
        assert.deepEqual(tools,['select','pan',...(editable ? types : [])]);
        if (view!==page) await view.close();
    }
    stage = 'POST objects';
    const expected = [];
    for (const [index,type] of types.entries()) {
        const fields = {type,x:150+index*145,y:200,w:120,h:100,text:type};
        const response = await api.post(url,options('editor',fields));
        assert.equal(response.status(),200);
        const {id} = await response.json();
        assert.ok(id);
        expected.push({id,...fields});
    }
    stage = 'PATCH and permissions';
    const sticky = url+'/'+expected[0].id;
    assert.equal((await api.patch(sticky,options('owner',{text:'Updated'}))).status(),200);
    expected[0].text = 'Updated';
    for (const role of ['commenter','viewer']) {
        assert.equal((await api.patch(sticky,options(role,{text:'Denied'}))).status(),403);
        assert.equal((await api.post(url,options(role,{type:'rect'}))).status(),403);
    }
    stage = 'GET objects';
    const list = await api.get(url,options('viewer'));
    assert.equal(list.status(),200);
    const {objects} = await list.json();
    assert.equal(objects.length,types.length);
    for (const row of expected) {
        const actual = objects.find(o=>o.id===row.id);
        for (const [field,value] of Object.entries(row)) assert.equal(actual[field],value);
    }
    stage = 'live canvas after API patch';
    // Wait for delivery over the existing stream, without refreshing the page.
    await page.keyboard.press('i');
    await page.waitForFunction(()=>document.querySelector('.statRow b')?.textContent==='6');
    await page.keyboard.press('Escape');
    await page.mouse.dblclick(190,240);
    await page.waitForSelector('textarea');
    assert.equal(await page.locator('textarea:visible').inputValue(),'Updated');
    console.log('PASS: clean Chrome session, four roles, six tools, API writes, live canvas and permission checks');
} catch (error) {
    // Browser errors can contain private URLs.
    console.error('Evaluation failed at '+stage+' ('+error.name+')');
    process.exitCode = 1;
} finally { await browser.close(); }
