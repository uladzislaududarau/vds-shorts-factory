// Composition of one beat: line breaks, sizes, accents, safe zones (Shorts/Reels/TikTok UI) and faces.
// Output is in output pixels with the origin in the frame centre, y up (the 3D world's z = 0 plane).
import {measure,kerning,glyphOutline,fallbackAdvance,metrics,type Face} from './fonts';
import {hyphenate,type Analysed} from './analysis';
import type {StyleDef} from './styles';
import type {FaceSample,GlyphPlace,Layout,WordPlace,Zone} from './types';
import type {VideoAspect} from '../video-formats';

type Rect={x:number;y:number;w:number;h:number};
type Token={text:string;face:Face;scale:number;tracking:number;accent:boolean;src:Analysed;width:number;stop:boolean};

export function safeRect(W:number,H:number,format:VideoAspect,safe:boolean):Rect{
 // 9:16 keeps clear of the platform UI: action buttons on the right, title/description at the bottom, top bar.
 const m=format==='9:16'?(safe?{l:.06,r:.15,t:.12,b:.23}:{l:.05,r:.05,t:.05,b:.06}):(safe?{l:.06,r:.06,t:.08,b:.12}:{l:.04,r:.04,t:.05,b:.06});
 return {x:W*m.l,y:H*m.t,w:W*(1-m.l-m.r),h:H*(1-m.t-m.b)};
}
function zoneRect(zone:Zone,safe:Rect,H:number):Rect{
 const top=safe.y,bottom=safe.y+safe.h,span=bottom-top;
 const band:Record<Zone,[number,number]>={upper:[0,.4],center:[.27,.73],lower:[.56,1]};
 const [a,b]=band[zone];
 return {x:safe.x,y:top+span*a,w:safe.w,h:span*(b-a)};
}

const displayText=(word:string,upper:boolean)=>{
 // Trailing commas/full stops are dropped (captions are not prose); ?! and quotes stay.
 let t=word.replace(/[.,;:…]+(["»”)]*)$/u,'$1').replace(/^[«"“(]+$/u,'');
 if(!t)t=word;
 return upper?t.toLocaleUpperCase('ru'):t;
};

function tokens(words:Analysed[],accent:number,def:StyleDef):Token[]{
 return words.map((w,i)=>{
  const isAccent=i===accent;
  const small=def.layout.mode==='editorial'&&!isAccent;
  const face=isAccent&&def.accentFace?def.accentFace:small&&def.smallFace?def.smallFace:def.face;
  const upper=def.layout.mode==='editorial'?small:def.uppercase;
  const text=displayText(w.word,upper);
  const tracking=small?(def.smallTracking??def.tracking):def.tracking;
  const scale=isAccent?def.layout.accentScale:small?(def.layout.smallScale??1):1;
  return {text,face,scale,tracking,accent:isAccent,src:w,width:measure(face,text,tracking),stop:w.stop};
 });
}

type Line={tokens:Token[];width:number;height:number;size?:number};
const SPACE=.3;
function lineOf(tokens:Token[],lineHeight:number):Line{
 let width=0,height=0;
 tokens.forEach((t,i)=>{width+=t.width*t.scale+(i?SPACE*Math.max(t.scale,tokens[i-1].scale)*.9:0);height=Math.max(height,t.scale*lineHeight)});
 return {tokens,width,height};
}
/** Every way to cut n tokens into at most `max` consecutive lines (n ≤ 7 keeps this tiny). */
function partitions(n:number,max:number):number[][]{
 const out:number[][]=[];
 const rec=(start:number,cuts:number[])=>{if(start===n){out.push(cuts);return}if(cuts.length>=max)return;for(let end=start+1;end<=n;end++)rec(end,[...cuts,end])};
 rec(0,[]);return out;
}

function arrange(tk:Token[],def:StyleDef,maxW:number,maxH:number):{lines:Line[];size:number}{
 const lh=def.layout.lineHeight;
 let best:{lines:Line[];size:number;score:number}|null=null;
 for(const cuts of partitions(tk.length,Math.min(def.layout.maxLines,tk.length))){
  let from=0;const lines:Line[]=cuts.map(end=>{const l=lineOf(tk.slice(from,end),lh);from=end;return l});
  if(def.layout.mode==='editorial'){
   // The accent word owns its line; small words may share.
   if(lines.some(l=>l.tokens.length>1&&l.tokens.some(t=>t.accent)))continue;
  }
  let size:number,score:number;
  if(def.layout.mode==='justify'){
   // Brutal poster: every line is scaled to the full measure.
   const sizes=lines.map(l=>maxW/Math.max(.01,l.width));
   const capped=sizes.map(s=>Math.min(s,def.layout.maxSize*1.5));
   const height=lines.reduce((h,l,i)=>h+capped[i]*lh,0);
   const k=height>maxH?maxH/height:1;
   lines.forEach((l,i)=>l.size=capped[i]*k);
   size=Math.min(...lines.map(l=>l.size!));
   const ratio=Math.max(...lines.map(l=>l.size!))/Math.max(1,size);
   score=size*(ratio>3?.55:1)*(lines.length===1&&tk.length>2?.8:1)-(lines.some(l=>l.tokens.length===1&&l.tokens[0].stop)?size*.4:0);
  }else{
   const widest=Math.max(...lines.map(l=>l.width)),height=lines.reduce((h,l)=>h+l.height,0);
   size=Math.min(maxW/Math.max(.01,widest),maxH/Math.max(.01,height),def.layout.maxSize);
   const narrow=Math.min(...lines.map(l=>l.width))/Math.max(.01,widest);
   score=size*(1-.2*(1-narrow)*(lines.length>1?1:0))*(1-.07*(lines.length-1));
   if(lines.some(l=>l.tokens.length===1&&l.tokens[0].stop))score-=size*.35;
   if(lines.length>1&&lines[lines.length-1].tokens.every(t=>t.stop))score-=size*.3;
   // A short word alone on the last line reads as a typo, not a composition.
   if(lines.length>1){const last=lines[lines.length-1].tokens;if(last.length===1&&[...last[0].text].length<=4&&tk.length>2)score-=size*.3}
  }
  if(!best||score>best.score)best={lines,size,score};
 }
 return best!;
}

function overlap(a:Rect,b:Rect){const w=Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x)),h=Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));return w*h}

export function facesDuring(faces:FaceSample[],from:number,to:number,W:number,H:number):Rect[]{
 const out:Rect[]=[];
 for(const s of faces){if(s.t<from-.4||s.t>to+.4)continue;for(const [x,y,w,h] of s.faces){const p=.06;out.push({x:(x-w*p)*W,y:(y-h*p*1.5)*H,w:w*(1+2*p)*W,h:h*(1+3*p)*H})}}
 return out;
}

export type LayoutOptions={W:number;H:number;format:VideoAspect;safe:boolean;zones:Zone[];faces:Rect[];variant:number;rotate:boolean;sizeScale:number;verticalOffset:number};

function adjustLayout(layout:Layout,safe:Rect,o:LayoutOptions):Layout{
 if(o.sizeScale===1&&o.verticalOffset===0)return layout;
 const {box}=layout;
 const scale=Math.min(o.sizeScale,safe.w/box.w,safe.h/box.h);
 const w=box.w*scale,h=box.h*scale;
 const centerX=box.x+box.w/2,centerY=box.y+box.h/2;
 const left=safe.x-o.W/2,bottom=o.H/2-safe.y-safe.h;
 const x=Math.max(left,Math.min(left+safe.w-w,centerX-w/2));
 const y=Math.max(bottom,Math.min(bottom+safe.h-h,centerY-o.verticalOffset*o.H-h/2));
 const transform=(point:{x:number;y:number;size:number})=>({x:x+w/2+(point.x-centerX)*scale,y:y+h/2+(point.y-centerY)*scale,size:point.size*scale});
 return {...layout,box:{x,y,w,h},words:layout.words.map(word=>({...word,...transform(word),width:word.width*scale,
  glyphs:word.glyphs.map(glyph=>({...glyph,...transform(glyph),w:glyph.w*scale}))}))};
}

/** Compose a beat. Tries the preferred zones in order and keeps the first that leaves faces uncovered. */
export function layoutBeat(words:Analysed[],accent:number,def:StyleDef,o:LayoutOptions):Layout{
 const safe=safeRect(o.W,o.H,o.format,o.safe);
 let mode:Layout['mode']=def.layout.mode;
 // Brutal compositions rotate between horizontal, vertical and diagonal (never two verticals in a row).
 if(mode==='justify'&&o.rotate){const chars=words.reduce((n,w)=>n+w.word.length,0);if(o.variant===1&&words.length<=2&&chars<=14&&o.format==='9:16')mode='vertical';else if(o.variant===2)mode='diagonal'}
 let best:{layout:Layout;cover:number}|null=null;
 for(const zone of o.zones){
  const layout=adjustLayout(compose(words,accent,def,mode,zone,safe,o),safe,o);
  const box={x:layout.box.x+o.W/2,y:o.H/2-layout.box.y-layout.box.h,w:layout.box.w,h:layout.box.h};
  const cover=o.faces.reduce((n,f)=>n+overlap(box,f),0)/Math.max(1,box.w*box.h);
  if(!best||cover<best.cover-.001)best={layout,cover};
  if(cover<.02)break;
 }
 return best!.layout;
}

function compose(words:Analysed[],accent:number,def:StyleDef,mode:Layout['mode'],zone:Zone,safe:Rect,o:LayoutOptions):Layout{
 const W=o.W,H=o.H;
 let zr=zoneRect(zone,safe,H);
 let maxW=safe.w*def.layout.fill,maxH=zr.h;
 if(mode==='vertical'){zr={x:safe.x,y:safe.y,w:safe.w,h:safe.h};maxW=safe.h*.86;maxH=safe.w*.42}
 if(mode==='diagonal'){maxW*=.9;maxH*=.85}
 let tk=tokens(words,accent,def);
 let plan=arrange(tk,{...def,layout:{...def.layout,mode:mode==='vertical'||mode==='diagonal'?'justify':def.layout.mode}},maxW,maxH);
 // Long Russian words: hyphenate the widest instead of shrinking the line to dust.
 for(let attempt=0;attempt<2&&plan.size<def.layout.minSize;attempt++){
  const widest=tk.reduce((b,t,i)=>t.width*t.scale>tk[b].width*tk[b].scale?i:b,0);
  const parts=hyphenate(tk[widest].text);if(!parts)break;
  const a={...tk[widest],text:parts[0],width:measure(tk[widest].face,parts[0],tk[widest].tracking)};
  const b={...tk[widest],text:parts[1],width:measure(tk[widest].face,parts[1],tk[widest].tracking)};
  const next=[...tk.slice(0,widest),a,b,...tk.slice(widest+1)];
  const tried=arrange(next,{...def,layout:{...def.layout,maxLines:def.layout.maxLines+1,mode:mode==='vertical'||mode==='diagonal'?'justify':def.layout.mode}},maxW,maxH);
  if(tried.size>plan.size*1.08){tk=next;plan=tried}else break;
 }
 const lines=plan.lines;
 const baseSize=plan.size;
 const cap=.72;
 // Measure the block.
 const lineSize=(l:Line)=>l.size??baseSize;
 const heights=lines.map(l=>mode==='justify'||mode==='vertical'||mode==='diagonal'?lineSize(l)*def.layout.lineHeight:l.height*baseSize);
 const widths=lines.map(l=>l.width*lineSize(l));
 const blockH=heights.reduce((a,b)=>a+b,0),blockW=Math.max(...widths);
 const left=mode==='editorial';
 // Block placement in pixel space (y down), then converted to world space.
 let cx=safe.x+safe.w/2,cy=zr.y+zr.h/2;
 if(mode==='vertical'){cx=safe.x+blockH/2+safe.w*.02;cy=safe.y+safe.h/2}
 const top=cy-blockH/2;
 const placed:WordPlace[]=[];let gi=0;
 let y=top;
 lines.forEach((line,li)=>{
  const size=lineSize(line);
  const lh=heights[li];
  let x=left?safe.x+safe.w*(1-def.layout.fill)*.35+(li%2?safe.w*.06:0):cx-widths[li]/2;
  line.tokens.forEach((t,ti)=>{
   if(ti)x+=SPACE*Math.max(t.scale,line.tokens[ti-1].scale)*.9*size;
   const s=size*t.scale;
   const m=metrics(t.face);
   const baseline=y+lh/2+s*cap/2+(left&&!t.accent?0:0);
   const glyphs:GlyphPlace[]=[];
   const chars=[...t.text];let gx=x;
   chars.forEach((ch,ci)=>{
    const out=glyphOutline(t.face,ch);
    const adv=(out?out.advance:fallbackAdvance(ch))*s;
    glyphs.push({char:ch,x:gx-W/2,y:H/2-baseline,size:s,face:t.face,word:placed.length,line:li,i:gi++,w:adv});
    gx+=adv+t.tracking*s+(chars[ci+1]?kerning(t.face,ch,chars[ci+1])*s:0);
   });
   void m;
   const width=gx-x;
   placed.push({index:t.src.index,text:t.text,x:x-W/2,y:H/2-baseline,width,size:s,line:li,face:t.face,accent:t.accent,glyphs,start:t.src.start,end:t.src.end,score:t.src.score});
   x=gx;
  });
  y+=lh;
 });
 const rotation=mode==='vertical'?Math.PI/2:mode==='diagonal'?(o.variant%2?.19:-.19):0;
 // World-space bounding box (before rotation; rotation pivots on its centre).
 const bx=(left?safe.x+safe.w*(1-def.layout.fill)*.35:cx-blockW/2)-W/2;
 const box={x:bx,y:H/2-top-blockH,w:left?blockW+safe.w*.06:blockW,h:blockH};
 if(rotation){
  // Rotated compositions report the rotated bounds for face checks.
  const c=Math.abs(Math.cos(rotation)),s=Math.abs(Math.sin(rotation));
  const w2=box.w*c+box.h*s,h2=box.w*s+box.h*c,mx=box.x+box.w/2,my=box.y+box.h/2;
  return {words:placed,box:{x:mx-w2/2,y:my-h2/2,w:w2,h:h2},rotation,zone,lines:lines.length,mode};
 }
 return {words:placed,box,rotation,zone,lines:lines.length,mode};
}
