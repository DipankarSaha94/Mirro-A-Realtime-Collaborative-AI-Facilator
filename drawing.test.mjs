import test from 'node:test';
import assert from 'node:assert/strict';
import {layoutGraph,orderScene,bounds,onLine} from './public/drawing.js';

test('diagram centers branches, removes duplicate edges and preserves feedback',()=>{
    const {vertices,edges}=layoutGraph(['Client','API','Cache','DB'],
        [[0,1],[0,2],[1,3],[2,3],[3,0],[0,1],[2,2]]);
    assert.equal(edges.length,5);
    const [client,api,cache,db]=vertices;
    assert.ok(client.x<api.x && api.x<db.x);
    assert.equal(api.x,cache.x);
    assert.equal(client.y,(api.y+cache.y)/2);
    const cards=vertices.map(({x,y})=>({x,y,w:210,h:90,type:'rect',diagram:'d'}));
    const [line]=orderScene([...cards,{type:'connector',from:3,to:0,diagram:'d'}],i=>cards[i]);
    const lane=line.points[1][1];
    assert.ok(lane<0 && bounds([line,...cards])[1]<lane);
    assert.ok(onLine(line.points,{x:300,y:lane},3));
    assert.ok(!onLine(line.points,{x:300,y:lane+10},3));
});

test('export bounds include reversed lines and padding',()=>{
    assert.deepEqual(bounds([{x:50,y:60,w:-100,h:-150}]),[-90,-130,180,230]);
});
