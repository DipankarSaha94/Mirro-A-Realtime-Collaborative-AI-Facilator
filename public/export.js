import {bounds,box,primitives} from './drawing.js';

const ns='http://www.w3.org/2000/svg';
function svgElement(tag,attributes) {
    const el=document.createElementNS(ns,tag);
    for(const [key,value] of Object.entries(attributes)) el.setAttribute(key,value);
    return el;
}

export function vector({area,groups,title}) {
    const svg=svgElement('svg',{width:area[2],height:area[3],viewBox:area.join(' ')});
    const name=svgElement('title',{});
    name.textContent=title;
    svg.append(name);
    for(const {type,parts} of groups) {
        const g=svgElement('g',{'data-type':type});
        for(const p of parts) {
            if(p.str) {
                const text=svgElement('text',{x:p.x,y:p.y,fill:p.color,'font-family':'system-ui, sans-serif',
                    'font-size':p.size,'font-weight':p.bold?700:400,textLength:p.length,lengthAdjust:'spacingAndGlyphs'});
                text.textContent=p.str;
                g.append(text);
            } else {
                g.append(svgElement('path',{d:p.path,fill:p.fill||'none',stroke:p.stroke||'none',
                    'stroke-width':2,'stroke-linejoin':'round','stroke-dasharray':p.dash?'8 6':'none'}));
            }
        }
        svg.append(g);
    }
    return svg;
}

function download(blob,filename) {
    const a=document.createElement('a');
    a.href=URL.createObjectURL(blob);
    a.download=filename;
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}

// Browser printing retains the system's font shaping for non-Latin scripts and emoji.
function printUnicode(pages) {
    const frame=document.createElement('iframe');
    frame.style='position:fixed;width:1px;height:1px;bottom:0;right:0;border:none';
    frame.title='Print board as PDF';
    document.body.append(frame);
    const win=frame.contentWindow, doc=win.document;
    const style=doc.createElement('style');
    style.textContent='@page{size:A4 landscape;margin:12mm}body{font:14px system-ui;margin:0;color:#252538}section{break-after:page}section:last-child{break-after:auto}h2{margin:0 0 3mm;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}svg{width:100%;height:161mm}';
    doc.head.append(style);
    pages.forEach((page,i)=>{
        const section=doc.createElement('section'), heading=doc.createElement('h2');
        heading.textContent='Mirro  /  '+page.title+'  ·  '+(i+1)+' / '+pages.length;
        section.append(heading,vector(page));
        doc.body.append(section);
    });
    win.onafterprint=()=>frame.remove();
    win.focus();
    win.print();
}

async function pdf(pages,filename,notify) {
    const {PDFDocument,StandardFonts,rgb}=await import('./pdf-lib.js');
    const doc=await PDFDocument.create();
    doc.setTitle(pages[0].title);
    doc.setCreator('Mirro');
    const regular=await doc.embedFont(StandardFonts.Helvetica);
    const bold=await doc.embedFont(StandardFonts.HelveticaBold);
    const charset=new Set(regular.getCharacterSet());
    const supported=s=>Array.from(s).every(ch=>charset.has(ch.codePointAt(0)));
    if (pages.some(p=>!supported(p.title)||p.groups.some(g=>g.parts.some(item=>item.str&&!supported(item.str))))) {
        notify('Choose Save as PDF to preserve these characters.');
        printUnicode(pages);
        return;
    }
    const color=s=>rgb(...[1,3,5].map(i=>parseInt(s.slice(i,i+2),16)/255));
    pages.forEach(({title,area,groups},index)=>{
        const [x,y,w,h]=area;
        const [pw,ph]=w>=h?[841.89,595.28]:[595.28,841.89];
        const page=doc.addPage([pw,ph]);
        const scale=Math.min((pw-56)/w,(ph-94)/h);
        const left=(pw-w*scale)/2-x*scale, top=ph-57-(ph-94-h*scale)/2+y*scale;
        const rule=level=>page.drawLine({start:{x:30,y:level},end:{x:pw-30,y:level},thickness:.7,color:color('#dce0ef')});
        const purple=color('#6040ce');
        page.drawText('mirro',{font:bold,x:30,y:ph-36,size:18,color:purple});
        const heading=title.slice(0,100);
        page.drawText(heading,{font:bold,x:95,y:ph-35,size:Math.min(14,(pw-130)/Math.max(1,bold.widthOfTextAtSize(heading,1))),color:color('#252538')});
        rule(ph-51);rule(34);
        page.drawText(groups.length+' objects',{font:regular,size:9,x:30,y:18,color:color('#535875')});
        page.drawText((index+1)+' / '+pages.length,{font:bold,size:9,x:pw-76,y:18,color:purple});
        for(const {parts} of groups) for(const p of parts) {
            if(p.str) {
                const font=p.bold?bold:regular;
                const size=Math.min(p.size,p.length/Math.max(.01,font.widthOfTextAtSize(p.str,1)));
                page.drawText(p.str,{font,x:left+p.x*scale,y:top-p.y*scale,size:size*scale,color:color(p.color)});
            } else {
                page.drawSvgPath(p.path,{x:left,y:top,scale,
                    color:p.fill?color(p.fill):undefined,
                    borderColor:p.stroke?color(p.stroke):undefined,borderWidth:p.stroke?2:0,
                    borderDashArray:p.dash?[8,6]:undefined});
            }
        }
    });
    download(new Blob([await doc.save()],{type:'application/pdf'}),filename+'.pdf');
}

export async function exportVector(ext,objects,title,byFrame,notify) {
    const context=document.createElement('canvas').getContext('2d');
    const filename=(title.replace(/[^\w .-]/g,'_').slice(0,64).trim()||'Mirro');
    const page=(list,name)=>({
        area:bounds(list), title:name.replace(/[\r\n\t]/g,' '),
        groups:list.map(o=>({type:o.type,parts:primitives(o,context)}))
    });
    if (ext==='SVG') {
        const content=new XMLSerializer().serializeToString(vector(page(objects,title)));
        download(new Blob([content],{type:'image/svg+xml;charset=utf-8'}),filename+'.svg');
        return;
    }
    const pages=byFrame ? objects.filter(o=>o.type==='frame').map((frame,i)=>{
        const inside=objects.filter(o=>{
            if(o.type==='frame') return o===frame;
            const [x,y,w,h]=box(o),cx=x+w/2,cy=y+h/2;
            return cx>=frame.x && cx<=frame.x+frame.w && cy>=frame.y && cy<=frame.y+frame.h;
        });
        return page(inside,title+' / '+(frame.text||'Frame '+(i+1)));
    }) : [page(objects,title)];
    if(!pages.length) throw Error('Add a frame before exporting frame pages.');
    await pdf(pages,filename,notify);
}
