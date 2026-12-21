import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync,rmSync,readdirSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';

test('legacy migration, account ownership, workspace overrides, links and session revocation', async t => {
    const dir = mkdtempSync(join(tmpdir(),'mirro-access-'));
    const file = join(dir,'db.sqlite');
    const db = new DatabaseSync(file);
    db.exec(`
        CREATE TABLE boards(id PRIMARY KEY,title,space,owner,snapshot);
        CREATE TABLE grants(token PRIMARY KEY,board,role,name);
        CREATE TABLE sessions(token PRIMARY KEY,name);
        INSERT INTO sessions VALUES('old','Owner');
        INSERT INTO boards VALUES('demo','Evaluation','Demo','Owner',NULL);
        INSERT INTO grants VALUES('old-demo','demo','owner','Owner'),
            ('editor','demo','editor','editor'),('commenter','demo','commenter','commenter'),
            ('viewer','demo','viewer','viewer');
    `);
    const server = spawn(process.execPath,['server.mjs'],{env:{...process.env,
        HOST:'127.0.0.1',PORT:'0',DB:file,ENABLE_EVAL:'true',AI_PROVIDER:'local',
        OPENAI_API_KEY:'',GEMINI_API_KEY:''},stdio:['ignore','pipe','inherit']});
    t.after(async()=>{
        if (server.exitCode===null) {
            server.kill();
            await once(server,'exit');
        }
        db.close();
        rmSync(dir,{recursive:true,force:true});
    });
    let log = '';
    for await (const chunk of server.stdout.iterator({destroyOnReturn:false})) {
        log += stripVTControlCharacters(chunk.toString());
        if (/listening on \d+\r?\n/.test(log)) break;
    }
    const port = log.match(/listening on (\d+)/)[1];
    const backup = new DatabaseSync(join(dir,readdirSync(dir).find(f=>f.includes('.before-members-'))),{readOnly:true});
    assert.equal(backup.prepare('PRAGMA user_version').get().user_version,0);
    assert.equal(backup.prepare('SELECT count(*) AS n FROM grants').get().n,4);
    backup.close();
    const base = 'http://127.0.0.1:'+port+'/api/';
    async function call(path,key,body,status=200) {
        const response = await fetch(base+path,{method:body?'POST':'GET',
            headers:{Authorization:'Bearer '+key},body:body && JSON.stringify(body)});
        assert.equal(response.status,status,path);
        if (response.headers.get('content-type')?.includes('json')) return response.json();
    }
    const password='example-password';
    const signup = async name=>(await call('register','',{name,password})).token;
    const owner=await signup('Owner'), guest=await signup('Guest');
    assert.equal((await call('boards/demo','old-demo')).role,'owner');
    await call('dashboard','old',null,401);
    await call('boards/demo',owner,null,403);
    const demo=await call('eval/session','',{});
    await call('boards/'+demo.board_id,owner,null,403);
    assert.deepEqual(await call('boards',owner),[]);
    const {wid}=await call('workspaces',owner,{space:'Team'});
    const addBoard=async title=>(await call('boards',owner,{title,space:'Team'})).board_id;
    const a=await addBoard('First');
    const scope='workspaces/'+wid+'/members';
    const members='boards/'+a+'/members';
    const invite={name:'Guest',role:'editor'};
    await call(scope,guest,invite,403);
    await call(scope,owner,{...invite,name:'Missing'},404);
    await call(scope,owner,invite,204);
    const b=await addBoard('Second');
    const shared=await call('dashboard',guest);
    assert.equal(shared.boards.length,2);
    assert.ok(shared.boards.every(item=>item.source==='workspace' && item.role==='editor' && !item.token));
    assert.equal(shared.spaces[0].wid,wid);
    await call(members,guest,null,403);
    await call(members,guest,invite,403);
    await call(members,owner,{...invite,role:'owner'},400);
    await call(members,owner,{...invite,name:'Owner'},400);
    await call(members,owner,{...invite,role:'viewer'},204);
    await call('boards/'+a+'/sync',guest,{ops:[]},403);
    await call(scope,owner,{...invite,role:'commenter'},204);
    assert.equal((await call('boards/'+a,guest)).role,'viewer');
    assert.equal((await call('boards/'+b,guest)).role,'commenter');
    await call(members,owner,{...invite,role:null},204);
    assert.equal((await call('boards/'+a,guest)).role,'commenter');
    await call(scope,owner,{...invite,role:null},204);
    await call('boards/'+a,guest,null,403);
    assert.deepEqual(await call('boards',guest),[]);

    const {token}=await call('boards/'+a+'/share',owner,invite);
    const [link]=await call(members,owner);
    assert.equal(link.source,'link');
    assert.ok(!link.token);
    await call('boards/'+b+'/members',owner,{member:link.member,role:null},404);
    await call(members,owner,{member:link.member,role:'viewer'},204);
    assert.equal((await call('boards/'+a,token)).role,'viewer');
    await call(members,owner,{member:link.member,role:null},204);
    await call('boards/'+a,token,null,403);
    const other=(await call('login','',{name:'Owner',password})).token;
    await call('password',owner,{current:'wrong',password:'new-password'},403);
    await call('password',owner,{current:password,password:'new-password'},204);
    await call('dashboard',other,null,401);
    await call('login','',{name:'Owner',password},401);
    const renewed=(await call('login','',{name:'Owner',password:'new-password'})).token;
    assert.equal((await call('boards',renewed)).length,2);
    db.prepare('UPDATE sessions SET expires=1 WHERE token=?').run(renewed);
    await call('dashboard',renewed,null,401);
    await call('boards/'+a,renewed,null,403);
    await call('logout',owner,{},204);
    await call('boards/'+a,owner,null,403);
});
