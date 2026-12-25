import test from 'node:test';
import assert from 'node:assert/strict';
import { configuration, generate } from './ai.mjs';

const env = { GEMINI_API_KEY: 'test-secret' };
const notes = [{ id:'a', text:'Fix latency' }, { id:'b', text:'Slow dashboard' }];
const cases = {
    diagram: {nodes:['Client','API','Database'], edges:[[0,1],[1,2]]},
    cluster: {groups:[{label:'Performance', ids:['a','b']}]},
    summary: {summary:'Speed matters', actions:['Measure latency']},
    critique: {findings:[{id:'a', text:'Add timeout handling'}]}
};
const reply = result => Response.json({candidates:[{content:{parts:[{text:JSON.stringify(result)}]}}]});
const local = () => ({summary:'demo', actions:[]});

test('Gemini retries a temporary outage once and only applies the final result', async () => {
    const job = {task:'summary',notes};
    const signals=[];
    const result=await generate(job,assert.fail,env,async (_,opts)=>{
        signals.push(opts.signal);
        return signals.length===1 ? new Response(null,{status:503}) : reply(cases.summary);
    });
    assert.deepEqual(result,{...cases.summary,provider:'gemini'});
    assert.equal(signals.length,2);
    assert.equal(signals[0],signals[1]);
});

test('repeated outages expose only the status and respect long retry delays',async ()=>{
    for (const [status,after,count] of [[503,'1',2],[502,'90',1],[403,'1',1]]) {
        let calls=0;
        const result=await generate({task:'critique',notes},assert.fail,env,async ()=>{
            calls++;
            return new Response('private upstream detail',{status,headers:{'Retry-After':after}});
        });
        assert.equal(calls,count);
        assert.ok(result.error.includes('Gemini (HTTP '+status+')'));
        assert.ok(!result.error.includes('private'));
    }
});

test('Gemini uses a server-only header and validates all four tasks', async () => {
    assert.deepEqual(configuration(env), {provider:'gemini', model:'gemini-3.1-flash-lite'});
    for (const [task, value] of Object.entries(cases)) {
        const result = await generate({task, notes, prompt:'Draw API'}, local, env, async (url, options) => {
            assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent');
            assert.equal(options.headers['x-goog-api-key'], env.GEMINI_API_KEY);
            assert.ok(!options.body.includes(env.GEMINI_API_KEY));
            const data = JSON.parse(options.body);
            assert.equal(data.generationConfig.responseMimeType,'application/json');
            if (task === 'diagram') assert.ok(!options.body.includes('Slow dashboard'));
            return reply(value);
        });
        assert.deepEqual(result, {...value,provider:'gemini'});
    }
});

test('quota fallback is explicit, invalid responses and auth errors fail closed', async () => {
    const limited = async () => new Response(null,{status:429});
    const result = await generate({task:'summary', notes}, local, env, limited);
    assert.deepEqual(result, {...local(), provider:'local', fallback:'quota'});
    assert.ok((await generate({task:'critique', notes}, local, env, limited)).error);
    assert.ok((await generate({task:'summary', notes}, local, env, async () => new Response(null,{status:403}))).error);
    const bad = {cluster:{groups:[{label:'test',ids:['a','a']}]},diagram:{...cases.diagram,edges:[[1,99]]},summary:{actions:[]},critique:{findings:[{id:'unknown',text:'Test'}]}};
    for (const [task,value] of Object.entries(bad))
        assert.ok((await generate({task,notes},local,env,async () => reply(value))).error);
});

test('explicit local mode never sends data and OpenAI remains selectable',async () => {
    const config = {...env, OPENAI_API_KEY:'fake', AI_PROVIDER:'local'};
    const job = {task:'summary',notes};
    assert.equal((await generate(job,local,config,assert.fail)).provider,'local');
    const result = await generate(job,local,{...config,AI_PROVIDER:'openai'}, async (url, options) => {
        assert.equal(url,'https://api.openai.com/v1/chat/completions');
        assert.equal(options.headers.Authorization,'Bearer fake');
        return Response.json({choices:[{message:{content:JSON.stringify(cases.summary)}}]});
    });
    assert.equal(result.provider,'openai');
});
