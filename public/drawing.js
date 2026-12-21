// One geometry model for the interactive canvas, hit testing and exported files.
const ink = '#252538';
const border = '#525978';
const categories = [
    [/client|browser|mobile|user|frontend|web app/i, 'CLIENT', '#eae6ff', '#6443c5'],
    [/gateway|proxy|load balanc|cdn|firewall/i, 'EDGE', '#e0efff', '#2363ab'],
    [/cache|redis|memcached/i, 'CACHE', '#fff0ce', '#995409'],
    [/database|storage|postgres|sql|bucket|mongo|\bdb\b/i, 'STORAGE', '#d8f5e9', '#157254'],
    [/queue|stream|kafka|broker|event bus/i, 'MESSAGING', '#ffe4e4', '#af4052'],
    [/.*/, 'SERVICE', '#e1f3fc', '#126680']
];

export function layoutGraph(labels, edges) {
    const vertices = labels.map((label,i)=>({label,i,level:0,parents:[],children:[]}));
    const unique = new Map();
    for (const [a,b] of edges) {
        if (!vertices[a] || !vertices[b] || a === b || unique.has(a+'-'+b)) continue;
        vertices[a].children.push(b);
        vertices[b].parents.push(a);
        unique.set(a+'-'+b,[a,b]);
    }
    // Rank by the longest forward path. Break cycles deterministically, retaining return edges.
    const todo = new Set(vertices.map(v=>v.i));
    const layers = [];
    while (todo.size) {
        const next = [...todo].find(i=>vertices[i].parents.every(p=>!todo.has(p))) ?? todo.values().next().value;
        todo.delete(next);
        const node = vertices[next];
        (layers[node.level] ??= []).push(node);
        for (const child of node.children) if (todo.has(child))
            vertices[child].level = Math.max(vertices[child].level,node.level+1);
    }
    const rows = Math.max(...layers.map(layer=>layer.length));
    for (const layer of layers) {
        // Order branches by their parents' vertical centers to reduce crossings.
        for (const node of layer) {
            const ys = node.parents.map(p=>vertices[p].y).filter(Number.isFinite);
            node.order = ys.reduce((sum,y)=>sum+y,0)/(ys.length || 1);
        }
        layer.sort((a,b)=>a.order-b.order);
        layer.forEach((v,i)=>{
            v.x = v.level * 298;
            v.y = (i + (rows-layer.length)/2) * 152;
        });
    }
    return {vertices, edges:[...unique.values()]};
}

function route(o, lookup, groups) {
    const a = lookup(o.from), b = lookup(o.to);
    if (!a || !b || a.deleted || b.deleted) return [[o.x,o.y],[o.x+o.w,o.y+o.h]];
    const x=a.x+a.w/2, y=a.y+a.h/2, X=b.x+b.w/2, Y=b.y+b.h/2;
    const dx=X-x, dy=Y-y;
    if (o.diagram && a.diagram === o.diagram && b.diagram === o.diagram) {
        const group = groups.get(o.diagram);
        if (dx > 420 || dx < -420) {
            const lane = group.top - 36 - 15 * group.returns++;
            return [[x,a.y],[x,lane],[X,lane],[X,b.y]];
        }
        if (Math.abs(dx) > (a.w+b.w)/2 + 20) {
            const dir=Math.sign(dx), start=x+dir*a.w/2, end=X-dir*b.w/2, mid=(start+end)/2;
            return y === Y ? [[start,y],[end,Y]] : [[start,y],[mid,y],[mid,Y],[end,Y]];
        }
        if (Math.abs(dy) > (a.h+b.h)/2 + 20) {
            const dir=Math.sign(dy), start=y+dir*a.h/2, end=Y-dir*b.h/2, mid=(start+end)/2;
            return [[x,start],[x,mid],[X,mid],[X,end]];
        }
    }
    const scale = r => r.type === 'ellipse'
        ? Math.min(.5,1/Math.hypot(dx/(r.w/2||1),dy/(r.h/2||1)))
        : Math.min(.5,r.w/2/Math.abs(dx||.001),r.h/2/Math.abs(dy||.001));
    return [[x+dx*scale(a),y+dy*scale(a)],[X-dx*scale(b),Y-dy*scale(b)]];
}

export function orderScene(objects,lookup) {
    const groups = new Map(), frames = [], links = [], shapes = [];
    for (const o of objects) {
        if (o.type === 'frame') frames.push(o);
        else if (o.type === 'connector') links.push(o);
        else {
            shapes.push(o);
            if (o.diagram) {
                const group = groups.get(o.diagram) || {top:Infinity,returns:0};
                group.top = Math.min(group.top,o.y);
                groups.set(o.diagram,group);
            }
        }
    }
    return frames.concat(links.map(o=>({...o,points:route(o,lookup,groups)})),shapes);
}

export function box(o) {
    if (!o.points) return [o.x,o.y,o.w,o.h];
    const xs=o.points.map(p=>p[0]), ys=o.points.map(p=>p[1]);
    return [Math.min(...xs),Math.min(...ys),Math.max(...xs)-Math.min(...xs),Math.max(...ys)-Math.min(...ys)];
}

export function bounds(list) {
    let l=Infinity,t=Infinity,r=-Infinity,b=-Infinity;
    for (const o of list) {
        const [x,y,w,h]=box(o);
        l=Math.min(l,x,x+w); t=Math.min(t,y,y+h); r=Math.max(r,x,x+w); b=Math.max(b,y,y+h);
    }
    return list.length ? [l-40,t-40,r-l+80,b-t+80] : [0,0,800,600];
}

export function onLine(points,p,tolerance) {
    return points.slice(1).some(([a,b],i)=>{
        const [x,y]=points[i], dx=a-x, dy=b-y;
        const u=Math.max(0,Math.min(1,((p.x-x)*dx+(p.y-y)*dy)/(dx*dx+dy*dy||1)));
        return Math.hypot(x+u*dx-p.x,y+u*dy-p.y)<tolerance;
    });
}

function rect(x,y,w,h,r) {
    r=Math.max(0,Math.min(r,w/2,h/2));
    const a=x+w,b=y+h;
    return `M${x+r} ${y} H${a-r} Q${a} ${y} ${a} ${y+r} V${b-r} Q${a} ${b} ${a-r} ${b} H${x+r} Q${x} ${b} ${x} ${b-r} V${y+r} Q${x} ${y} ${x+r} ${y} Z`;
}
function ellipse(x,y,w,h) {
    const a=x+w/2,b=y+h/2,dx=w*.276142375,dy=h*.276142375;
    return `M${a} ${y} C${a+dx} ${y} ${x+w} ${b-dy} ${x+w} ${b} C${x+w} ${b+dy} ${a+dx} ${y+h} ${a} ${y+h} C${a-dx} ${y+h} ${x} ${b+dy} ${x} ${b} C${x} ${b-dy} ${a-dx} ${y} ${a} ${y} Z`;
}
export function primitives(o,c) {
    const parts=[];
    const {type,x,y,w,h}=o;
    const component = type==='rect' && o.diagram;
    const fill = /^#[0-9a-f]{6}$/i.test(o.color) ? o.color : '#ffffff';
    const label = (str,left,baseline,size,bold,color,width)=>{
        if (!str) return;
        c.font = (bold?'bold ':'')+size+'px system-ui';
        const length=Math.min(c.measureText(str).width,Math.max(1,width));
        parts.push({str,x:left,y:baseline,size,bold,color,length});
    };
    let tx=x+12, ty=y+25, limit=w-24;
    if (type==='connector') {
        const p=o.points, [a,b]=p.at(-2), [d,e]=p.at(-1);
        const angle=Math.atan2(e-b,d-a), u=Math.cos(angle), v=Math.sin(angle);
        parts.push({path:'M'+p.map(pair=>pair.join(' ')).join(' L'),stroke:border});
        parts.push({path:`M${d} ${e} L${d-12*u+6*v} ${e-12*v-6*u} L${d-12*u-6*v} ${e-12*v+6*u} Z`,fill:border});
        const [l,t,width,height]=box(o);
        tx=l+width/2+6; ty=t+height/2-8; limit=Math.max(width,120);
    } else if (component) {
        const [,tag,bg,accent]=categories.find(([pattern])=>pattern.test(o.text||''));
        parts.push({path:rect(x,y,w,h,14),fill:bg,stroke:accent});
        const inset=Math.min(16,w/7);
        parts.push({path:rect(x+inset,y+15,7,7,3),fill:accent});
        label(tag,x+inset+13,y+23,11,true,accent,w-2*inset-13);
        tx=x+inset;ty=y+49;limit=w-2*inset;
    } else if (type==='frame') {
        parts.push({path:rect(x,y,w,h,10),stroke:border,dash:true});
    } else if (type==='sticky') {
        parts.push({path:rect(x,y,w,h,3),fill,shadow:true});
    } else if (type==='ellipse') {
        parts.push({path:ellipse(x,y,w,h),fill,stroke:border});
        tx=x+w*.17;limit=w*.66;ty=y+h*.4;
    } else if (type==='rect') {
        parts.push({path:rect(x,y,w,h,10),fill,stroke:border});
    }
    const bold=type==='text'||!!component,size=type==='text'?21:17;
    c.font=(bold?'bold ':'')+size+'px system-ui';
    const end=type==='connector'?ty+23:y+h-3;
    for (const para of (o.text||'').split('\n')) {
        let row='';
        for (const word of para.split(' ')) {
            if (ty>end) break;
            if (row && c.measureText(row+' '+word).width>limit) {
                label(row,tx,ty,size,bold,ink,limit);
                ty+=23;row='';
            }
            row+=(row?' ':'')+word;
        }
        if (ty>end) break;
        label(row,tx,ty,size,bold,ink,limit);
        ty+=23;
    }
    return parts;
}

export function drawParts(c,parts) {
    for (const p of parts) {
        if (p.str) {
            c.font=(p.bold?'bold ':'')+p.size+'px system-ui';
            c.fillStyle=p.color;
            c.fillText(p.str,p.x,p.y,p.length);
            continue;
        }
        const path=new Path2D(p.path);
        if (p.fill) {
            if (p.shadow) {c.shadowColor='#26254224';c.shadowBlur=9;c.shadowOffsetY=5;}
            c.fillStyle=p.fill;c.fill(path);c.shadowColor='transparent';
        }
        if (p.stroke) {
            c.lineWidth=2;c.lineJoin='round';c.strokeStyle=p.stroke;
            c.setLineDash(p.dash?[8,6]:[]);c.stroke(path);
        }
    }
}
