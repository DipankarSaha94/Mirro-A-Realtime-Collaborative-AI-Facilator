// Seed an isolated evaluation board. Treat printed URLs like passwords.
const url = process.env.BASE_URL || 'http://localhost:3000';
const response = await fetch(url + '/api/eval/session', {method: 'POST'});
if (!response.ok) throw Error('Start Mirro with ENABLE_EVAL=true');
const session = await response.json();
const objects = [
    ['text', 110, 125, 'Launch retro · What needs attention?', '', 630, 55],
    ['sticky', 110, 200, 'Fix slow search on mobile', '#ffeb94'],
    ['sticky', 325, 200, 'Improve checkout layout', '#d6cbff'],
    ['sticky', 540, 200, 'Add tests for login errors', '#acf1cf'],
    ['sticky', 110, 365, 'Reduce dashboard latency', '#ffcec0'],
    ['sticky', 325, 365, 'Review color and design choices', '#c0e4ff'],
    ['sticky', 540, 365, 'Fix crash on upload', '#ffeb94']
];
for (const [type,x,y,text,color,w=185,h=135] of objects) {
    const result = await fetch(url+'/api/boards/'+session.board_id+'/objects', {
        method:'POST',
        headers:{Authorization:'Bearer '+session.owner_token,'Content-Type':'application/json'},
        body:JSON.stringify({type,x,y,text,color,w,h})
    });
    if (!result.ok) throw Error('Failed to create demo object');
}
for (const role of ['owner','editor','commenter','viewer'])
    console.log(role, url+'/#'+session.board_id+'/'+session[role+'_token']);
