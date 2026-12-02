// Local fonts with verified Cyrillic for Motion 3D (all SIL Open Font License, bundled from @fontsource).
// Glyph outlines are read with opentype.js and become real three.js shapes; nothing is fetched from the web.
import {parse} from 'opentype.js';
import * as THREE from 'three';

export type FontId='unbounded'|'russo'|'oswald'|'golos'|'manrope'|'montserrat'|'playfair';
export type Face={font:FontId;weight:number;italic?:boolean};

export const FONT_LABELS:Record<FontId,string>={unbounded:'Unbounded',russo:'Russo One',oswald:'Oswald',golos:'Golos Text',manrope:'Manrope',montserrat:'Montserrat',playfair:'Playfair Display'};
const PACKAGE:Record<FontId,string>={unbounded:'unbounded',russo:'russo-one',oswald:'oswald',golos:'golos-text',manrope:'manrope',montserrat:'montserrat',playfair:'playfair-display'};
// Latin + Cyrillic with their extensions: Russian first, Ukrainian/Kazakh/Serbian and European languages keep working.
const SUBSETS=['cyrillic','latin','cyrillic-ext','latin-ext'];
const FILES=import.meta.glob([
 '/node_modules/@fontsource/unbounded/files/unbounded-{cyrillic,latin,cyrillic-ext,latin-ext}-{900,600}-normal.woff',
 '/node_modules/@fontsource/russo-one/files/russo-one-{cyrillic,latin,latin-ext}-400-normal.woff',
 '/node_modules/@fontsource/oswald/files/oswald-{cyrillic,latin,cyrillic-ext,latin-ext}-{700,400}-normal.woff',
 '/node_modules/@fontsource/golos-text/files/golos-text-{cyrillic,latin,cyrillic-ext,latin-ext}-{800,500}-normal.woff',
 '/node_modules/@fontsource/manrope/files/manrope-{cyrillic,latin,cyrillic-ext,latin-ext}-{800,300}-normal.woff',
 '/node_modules/@fontsource/montserrat/files/montserrat-{cyrillic,latin,cyrillic-ext,latin-ext}-{900,600}-normal.woff',
 '/node_modules/@fontsource/montserrat/files/montserrat-{cyrillic,latin,cyrillic-ext,latin-ext}-800-italic.woff',
 '/node_modules/@fontsource/playfair-display/files/playfair-display-{cyrillic,latin,latin-ext}-700-normal.woff',
 '/node_modules/@fontsource/playfair-display/files/playfair-display-{cyrillic,latin,latin-ext}-{400,700}-italic.woff',
],{query:'?url',import:'default',eager:true}) as Record<string,string>;

type OTFont={unitsPerEm:number;ascender:number;descender:number;hasChar(c:string):boolean;charToGlyph(c:string):OTGlyph;getKerningValue(a:OTGlyph,b:OTGlyph):number};
type OTGlyph={index:number;advanceWidth:number;path:{commands:{type:string;x?:number;y?:number;x1?:number;y1?:number;x2?:number;y2?:number}[]}};
export type GlyphOutline={shapes:THREE.Shape[];advance:number;box:{x0:number;y0:number;x1:number;y1:number};empty:boolean};

const faceKey=(f:Face)=>`${f.font}-${f.weight}-${f.italic?'italic':'normal'}`;
const loaded=new Map<string,Promise<OTFont[]>>();
const ready=new Map<string,OTFont[]>();

/** Closest bundled weight for a face (every face listed above is guaranteed to exist). */
export function resolveFace(face:Face):Face{
 const style=face.italic?'italic':'normal';
 const options=Object.keys(FILES).filter(p=>p.includes(`/${PACKAGE[face.font]}-cyrillic-`)||p.includes(`/${PACKAGE[face.font]}-latin-`)).map(p=>p.match(/-(\d{3})-(normal|italic)\.woff$/)!).filter(m=>m&&m[2]===style).map(m=>+m[1]);
 const pool=options.length?options:Object.keys(FILES).filter(p=>p.includes(`/${PACKAGE[face.font]}-`)).map(p=>+(p.match(/-(\d{3})-/)?.[1]||400));
 const weight=pool.reduce((best,w)=>Math.abs(w-face.weight)<Math.abs(best-face.weight)?w:best,pool[0]??400);
 return {font:face.font,weight,italic:options.length?face.italic:false};
}

export function loadFace(face:Face):Promise<OTFont[]>{
 const f=resolveFace(face),key=faceKey(f);
 let job=loaded.get(key);
 if(!job){
  const style=f.italic?'italic':'normal';
  const urls=SUBSETS.map(s=>FILES[`/node_modules/@fontsource/${PACKAGE[f.font]}/files/${PACKAGE[f.font]}-${s}-${f.weight}-${style}.woff`]).filter(Boolean);
  job=Promise.all(urls.map(u=>fetch(u).then(r=>r.arrayBuffer()).then(b=>parse(b) as OTFont))).then(fonts=>{ready.set(key,fonts);return fonts});
  loaded.set(key,job);
 }
 return job;
}
export const faceReady=(face:Face)=>ready.has(faceKey(resolveFace(face)));

function fontFor(face:Face,char:string):OTFont|null{
 const fonts=ready.get(faceKey(resolveFace(face)));
 if(!fonts)return null;
 return fonts.find(f=>f.hasChar(char))||null;
}

/** Signed area of a sampled contour (font units, y up). */
const area=(pts:THREE.Vector2[])=>{let a=0;for(let i=0,j=pts.length-1;i<pts.length;j=i++)a+=(pts[j].x-pts[i].x)*(pts[j].y+pts[i].y);return a/2};
const inside=(p:THREE.Vector2,poly:THREE.Vector2[])=>{let c=false;for(let i=0,j=poly.length-1;i<poly.length;j=i++){const a=poly[i],b=poly[j];if((a.y>p.y)!==(b.y>p.y)&&p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x)c=!c}return c};

const outlines=new Map<string,GlyphOutline|null>();
/** Glyph outline in em units (1 em = 1), y up, origin on the baseline. null = no font has this character. */
export function glyphOutline(face:Face,char:string):GlyphOutline|null{
 const key=faceKey(resolveFace(face))+':'+char;
 if(outlines.has(key))return outlines.get(key)!;
 const font=fontFor(face,char);
 if(!font){if(ready.has(faceKey(resolveFace(face))))outlines.set(key,null);return null}
 const glyph=font.charToGlyph(char),k=1/font.unitsPerEm;
 // glyph.path is in font units, y up. Contours are rebuilt as Paths; holes are found by nesting
 // depth, so TrueType and CFF winding conventions both work.
 const flipped:THREE.Path[]=[];let path:THREE.Path|null=null;
 for(const c of glyph.path.commands){
  if(c.type==='M'){path=new THREE.Path();path.moveTo(c.x!*k,c.y!*k);flipped.push(path)}
  else if(!path)continue;
  else if(c.type==='L')path.lineTo(c.x!*k,c.y!*k);
  else if(c.type==='Q')path.quadraticCurveTo(c.x1!*k,c.y1!*k,c.x!*k,c.y!*k);
  else if(c.type==='C')path.bezierCurveTo(c.x1!*k,c.y1!*k,c.x2!*k,c.y2!*k,c.x!*k,c.y!*k);
  else if(c.type==='Z')path.closePath();
 }
 const sampled=flipped.map(p=>p.curves.length?p.getPoints(6):[]);
 const info=sampled.map((pts,i)=>({i,pts,a:Math.abs(area(pts))})).filter(c=>c.pts.length>2&&c.a>1e-6).sort((a,b)=>b.a-a.a);
 const depth=new Map<number,number>(),parent=new Map<number,number>();
 for(const c of info){
  let best=-1;
  for(const o of info){if(o.a<=c.a||o.i===c.i)continue;if(inside(c.pts[0],o.pts)&&inside(c.pts[Math.floor(c.pts.length/2)],o.pts)){if(best<0||o.a<info.find(x=>x.i===best)!.a)best=o.i}}
  parent.set(c.i,best);depth.set(c.i,best<0?0:depth.get(best)!+1);
 }
 const shapes:THREE.Shape[]=[];const byIndex=new Map<number,THREE.Shape>();
 for(const c of info){if(depth.get(c.i)!%2===0){const s=new THREE.Shape();s.curves=flipped[c.i].curves;s.autoClose=true;shapes.push(s);byIndex.set(c.i,s)}}
 for(const c of info){if(depth.get(c.i)!%2===1){const owner=byIndex.get(parent.get(c.i)!);if(owner){const h=new THREE.Path();h.curves=flipped[c.i].curves;owner.holes.push(h)}}}
 let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
 for(const c of info)for(const p of c.pts){x0=Math.min(x0,p.x);y0=Math.min(y0,p.y);x1=Math.max(x1,p.x);y1=Math.max(y1,p.y)}
 const empty=!shapes.length;
 const result={shapes,advance:glyph.advanceWidth*k,box:empty?{x0:0,y0:0,x1:glyph.advanceWidth*k,y1:.7}:{x0,y0,x1,y1},empty};
 outlines.set(key,result);
 return result;
}

/** Advance of a string in em, with kerning. Characters missing from the font use a system-font estimate. */
export function measure(face:Face,text:string,tracking=0):number{
 let w=0;const chars=[...text];
 for(let i=0;i<chars.length;i++){
  const font=fontFor(face,chars[i]);
  if(font){const g=font.charToGlyph(chars[i]);w+=g.advanceWidth/font.unitsPerEm;const next=chars[i+1];if(next&&font.hasChar(next))w+=font.getKerningValue(g,font.charToGlyph(next))/font.unitsPerEm}
  else w+=fallbackAdvance(chars[i]);
  if(i<chars.length-1)w+=tracking;
 }
 return w;
}
export function kerning(face:Face,a:string,b:string){const font=fontFor(face,a);if(!font||!font.hasChar(b))return 0;return font.getKerningValue(font.charToGlyph(a),font.charToGlyph(b))/font.unitsPerEm}
export function metrics(face:Face){const font=ready.get(faceKey(resolveFace(face)))?.[0];return font?{ascender:font.ascender/font.unitsPerEm,descender:font.descender/font.unitsPerEm,cap:.72}:{ascender:.9,descender:-.22,cap:.72}}

// Scripts the bundled fonts do not cover (CJK, Devanagari, emoji…) are drawn with the system font on a texture.
let probe:CanvasRenderingContext2D|null=null;
const FALLBACK_FAMILY='system-ui, -apple-system, "Segoe UI", "Noto Sans", "PingFang SC", "Hiragino Sans", "Apple SD Gothic Neo", "Kohinoor Devanagari", sans-serif';
export function fallbackAdvance(char:string){
 if(!probe)probe=document.createElement('canvas').getContext('2d');
 if(!probe)return .6;
 probe.font=`700 100px ${FALLBACK_FAMILY}`;
 return probe.measureText(char).width/100;
}
const textures=new Map<string,THREE.Texture>();
export function fallbackTexture(char:string){
 let tex=textures.get(char);
 if(!tex){
  const c=document.createElement('canvas');const size=256;const adv=fallbackAdvance(char);
  c.width=Math.max(8,Math.ceil(size*adv+16));c.height=size*1.4;
  const g=c.getContext('2d')!;g.font=`700 ${size}px ${FALLBACK_FAMILY}`;g.fillStyle='#fff';g.textBaseline='alphabetic';g.fillText(char,8,size*1.1);
  tex=new THREE.CanvasTexture(c);tex.colorSpace=THREE.SRGBColorSpace;tex.anisotropy=4;textures.set(char,tex);
 }
 return tex;
}
export const FALLBACK_BOX={top:1.1,height:1.4,pad:8/256};
