// The ten motion systems. build() turns a planned beat into real 3D objects (extruded, bevelled glyphs,
// PBR materials, masks, rings, shards); update() poses every object for an absolute time t. update() reads
// nothing but (beat, t, settings), so any frame can be drawn in any order: scrubbing, pause and export agree.
import * as THREE from 'three';
import {mergeGeometries} from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {clamp,expoOut,lerp,power3In,power3Out,power4In,power4Out,progress,sineInOut,spring,springVelocity,wobble} from './easing';
import {fallbackTexture,FALLBACK_BOX,glyphOutline,type Face} from './fonts';
import {edgeGeometry,flatGlyph,glyphGeometry,shardGeometry} from './geometry';
import {hash} from './analysis';
import {resolveStyle,type StyleDef} from './styles';
import {wordIn} from './timeline';
import type {Beat,GlyphPlace,MotionSettings,StyleId,WordPlace} from './types';

export type Env={room:THREE.Texture;chrome:THREE.Texture};
export type Ctx={settings:MotionSettings;W:number;H:number;env:Env};
type U={value:any};
type GlyphNode={pivot:THREE.Group;mesh:THREE.Object3D;place:GlyphPlace;k:number;j:number;r:number;edges?:THREE.LineSegments;layers?:THREE.Object3D[];shown?:string;mat?:THREE.MeshStandardMaterial;tile?:THREE.Object3D};
type WordNode={tileMat?:THREE.MeshStandardMaterial;hingeMat?:THREE.MeshBasicMaterial;group:THREE.Group;place:WordPlace;k:number;mats:THREE.Material[];glyphs:GlyphNode[];u:Record<string,U>;plate?:THREE.Mesh;clip?:THREE.Plane;clipTop?:THREE.Plane;layerMats?:THREE.Material[][]};
export type BeatScene={beat:Beat;def:StyleDef;root:THREE.Group;block:THREE.Group;words:WordNode[];extras:{rings?:THREE.Mesh[];streaks?:THREE.Mesh[];rule?:THREE.Mesh;bar?:THREE.Mesh};dispose:()=>void};

const color=(hex:string)=>new THREE.Color(hex);
const mix=(a:string,b:string,t:number)=>color(a).lerp(color(b),t);

/* ------------------------------------------------------------------ shader patches */

/** Liquid deformation for Liquid Chrome: travelling sine field in glyph space (em units). */
function liquid(mat:THREE.Material,u:Record<string,U>){
 u.uWave={value:0};u.uTime={value:0};
 mat.onBeforeCompile=sh=>{Object.assign(sh.uniforms,u);
  sh.vertexShader='uniform float uWave;uniform float uTime;\n'+sh.vertexShader.replace('#include <begin_vertex>',`#include <begin_vertex>
  transformed.x+=sin(transformed.y*6.0+uTime*3.1)*uWave;
  transformed.y+=sin(transformed.x*4.6+uTime*2.3)*uWave*.55;
  transformed.z+=sin((transformed.x+transformed.y)*5.2+uTime*2.7)*uWave*.9;`)};
 mat.customProgramCacheKey=()=>'liquid';
}
/** Shatter: each triangle flies along its own direction and spins about its centroid (uProg 0 = whole). */
function shards(mat:THREE.Material,u:Record<string,U>){
 u.uProg={value:0};u.uDist={value:1};
 mat.onBeforeCompile=sh=>{Object.assign(sh.uniforms,u);
  sh.vertexShader='uniform float uProg;uniform float uDist;attribute vec3 aCentroid;attribute vec3 aDir;attribute float aSpin;\n'+sh.vertexShader
   .replace('#include <beginnormal_vertex>',`#include <beginnormal_vertex>
   float sa=aSpin*uProg;mat3 srz=mat3(cos(sa),sin(sa),0.,-sin(sa),cos(sa),0.,0.,0.,1.);float sb=sa*.7;mat3 srx=mat3(1.,0.,0.,0.,cos(sb),sin(sb),0.,-sin(sb),cos(sb));
   objectNormal=srx*srz*objectNormal;`)
   .replace('#include <begin_vertex>',`#include <begin_vertex>
   vec3 rel=srx*srz*(transformed-aCentroid)*(1.0-uProg*.45);
   transformed=aCentroid+rel+aDir*uProg*uDist+vec3(0.,-uProg*uProg*uDist*.7,0.);`)};
 mat.customProgramCacheKey=()=>'shards';
}

/* ------------------------------------------------------------------ materials */

type Pair={face:THREE.Material;side:THREE.Material;all:THREE.Material[]};
function materials(def:StyleDef,ctx:Ctx,accent:boolean,u:Record<string,U>):Pair{
 const p=def.palette;const main=accent?p.accent:p.color;
 const std=(o:THREE.MeshStandardMaterialParameters)=>new THREE.MeshStandardMaterial({transparent:true,...o});
 const phys=(o:THREE.MeshPhysicalMaterialParameters)=>new THREE.MeshPhysicalMaterial({transparent:true,...o});
 let face:THREE.Material,side:THREE.Material;
 switch(def.id){
  case 'rise':case 'cascade':case 'marker':case 'focus':case 'decode':case 'flap':
   // Minimal styles: bright, readable faces with just enough shading to feel solid.
   face=std({color:main,roughness:.6,metalness:0,envMapIntensity:.35,emissive:color(main),emissiveIntensity:def.id==='decode'?.7:.55});
   side=std({color:mix(main,'#000000',.6),roughness:.7,envMapIntensity:.2});break;
  case 'monumental':
   face=std({color:main,roughness:.42,metalness:.04,envMapIntensity:.55,emissive:color(main),emissiveIntensity:.08});
   side=std({color:accent?mix(p.accent,'#000000',.45):color(p.side),roughness:.62,metalness:.1,envMapIntensity:.4});break;
  case 'chrome':
   face=side=phys({color:mix('#ffffff',main,accent?.55:.25),metalness:1,roughness:accent?.16:.1,clearcoat:1,clearcoatRoughness:.06,envMap:ctx.env.chrome,envMapIntensity:1.25});
   liquid(face,u);break;
  case 'brutal':
   face=std({color:accent?'#0B0B0B':main,roughness:.9,metalness:0,emissive:color(accent?'#000000':main),emissiveIntensity:accent?0:.5});
   side=std({color:accent?mix(p.accent,'#000000',.35):color(p.side),roughness:.8});break;
  case 'tunnel':
   face=std({color:main,roughness:.35,metalness:.15,envMapIntensity:.7,emissive:color(main),emissiveIntensity:accent?.45:.18});
   side=std({color:mix(accent?p.accent:p.side,'#000000',.35),roughness:.5,emissive:color(p.side),emissiveIntensity:.15});break;
  case 'shatter':
   face=std({color:main,roughness:.3,metalness:.1,emissive:color(main),emissiveIntensity:accent?.4:.12,envMapIntensity:.6});
   side=std({color:accent?mix(p.accent,'#000000',.5):color(p.side),roughness:.45,metalness:.2});
   shards(face,u);shards(side,u);break;
  case 'editorial':
   if(accent){face=side=phys({color:p.accent,metalness:1,roughness:.26,clearcoat:.6,clearcoatRoughness:.2,envMapIntensity:1.1})}
   else{face=std({color:main,roughness:.55,metalness:0,emissive:color(main),emissiveIntensity:.35});side=std({color:mix(p.color,'#000000',.3),roughness:.6})}
   break;
  case 'inflate':
   face=side=phys({color:main,roughness:.3,metalness:0,clearcoat:1,clearcoatRoughness:.12,sheen:.6,sheenColor:mix(main,'#ffffff',.6),envMapIntensity:.9,emissive:color(main),emissiveIntensity:.07});break;
  case 'velocity':
   face=std({color:main,roughness:.5,emissive:color(main),emissiveIntensity:accent?.6:.4});
   side=std({color:accent?mix(p.accent,'#000000',.45):color(p.side),roughness:.6});break;
  case 'stack':
   face=std({color:main,roughness:.45,emissive:color(main),emissiveIntensity:.35});
   side=std({color:mix(accent?p.accent:p.side,'#000000',.2),roughness:.6});break;
  case 'holo':
   face=side=phys({color:mix(main,'#ffffff',.2),metalness:.1,roughness:.04,opacity:.55,iridescence:1,iridescenceIOR:1.7,iridescenceThicknessMinimum:180,iridescenceThicknessMaximum:760,
    clearcoat:1,clearcoatRoughness:.02,envMapIntensity:1.7,emissive:color(accent?p.accent:p.side),emissiveIntensity:accent?.55:.3,depthWrite:false});
   break;
 }
 const all=face===side?[face]:[face,side];
 return {face,side,all};
}

/* ------------------------------------------------------------------ build */

function amp(ctx:Ctx,beat:Beat){return (.45+1.1*ctx.settings.intensity)*(beat.role==='rail'?.6:1)}
function depthOf(def:StyleDef,ctx:Ctx){return def.depth*(.25+1.5*ctx.settings.depth)}

function glyphMesh(place:GlyphPlace,def:StyleDef,ctx:Ctx,mats:Pair,shard:boolean,seed:number){
 const geo=glyphGeometry(place.face,place.char,depthOf(def,ctx),def.bevel,def.shear??0,def.id==='inflate'?Math.PI/2.4:Math.PI/5);
 if(geo){
  const g=shard?shardGeometry(geo.geometry,seed):geo.geometry;
  const mesh=new THREE.Mesh(g,mats.face===mats.side?mats.face:[mats.face,mats.side]);
  mesh.scale.setScalar(place.size);
  return {mesh,cx:geo.center.x*place.size,cy:geo.center.y*place.size,geo,own:null as THREE.Material|null};
 }
 const outline=glyphOutline(place.face,place.char);
 if(outline&&outline.empty)return null; // a space or an invisible character
 // No bundled glyph (CJK, Devanagari, emoji): the system font on a plane, animated like the others.
 const tex=fallbackTexture(place.char);
 const img=tex.image as HTMLCanvasElement;
 const w=img.width/256,h=FALLBACK_BOX.height;
 const mat=new THREE.MeshBasicMaterial({map:tex,transparent:true,color:(mats.face as THREE.MeshStandardMaterial).color??new THREE.Color('#fff'),depthWrite:false});
 const mesh=new THREE.Mesh(new THREE.PlaneGeometry(w,h),mat);
 mesh.scale.setScalar(place.size);
 return {mesh,cx:(w/2-FALLBACK_BOX.pad)*place.size,cy:(h/2-(FALLBACK_BOX.height-FALLBACK_BOX.top))*place.size,geo:null,own:mat};
}

export function buildBeat(beat:Beat,ctx:Ctx):BeatScene{
 const def=resolveStyle(beat.style,ctx.settings,beat.role);
 const root=new THREE.Group(),block=new THREE.Group();root.add(block);
 const L=beat.layout;
 const bx=L.box.x+L.box.w/2,by=L.box.y+L.box.h/2;
 root.position.set(bx,by,0);block.rotation.z=L.rotation;
 const disposables:{dispose:()=>void}[]=[];
 const words:WordNode[]=L.words.map((place,k)=>{
  const u:Record<string,U>={};
  const mats=materials(def,ctx,place.accent,u);
  disposables.push(...mats.all);
  const group=new THREE.Group();
  group.position.set(place.x-bx,place.y-by,0);
  block.add(group);
  const node:WordNode={group,place,k,mats:mats.all,glyphs:[],u};
  place.glyphs.forEach((gp,j)=>{
   const made=glyphMesh(gp,def,ctx,mats,def.id==='shatter',hash(beat.seed,gp.i));
   if(!made)return;
   if(made.own){node.mats.push(made.own);disposables.push(made.own,(made.mesh as THREE.Mesh).geometry)}
   const pivot=new THREE.Group();
   pivot.position.set(gp.x-place.x+made.cx,gp.y-place.y+made.cy,0);
   pivot.add(made.mesh);group.add(pivot);
   const g:GlyphNode={pivot,mesh:made.mesh,place:gp,k,j,r:hash(beat.seed,gp.i,'r')};
   if(def.id==='holo'&&made.geo){
    const lm=new THREE.LineBasicMaterial({color:mix(place.accent?def.palette.accent:def.palette.side,'#ffffff',.35),transparent:true,blending:THREE.AdditiveBlending,depthWrite:false});
    disposables.push(lm);node.mats.push(lm);
    g.edges=new THREE.LineSegments(edgeGeometry(made.geo.geometry),lm);g.edges.scale.setScalar(gp.size);pivot.add(g.edges);
   }
   if(def.id==='stack')g.layers=[];
   if((def.id==='decode'||def.id==='flap')&&made.geo){
    // Each letter changes on its own (scramble / flip): it gets its own face material.
    g.mat=(mats.face as THREE.MeshStandardMaterial).clone();
    (made.mesh as THREE.Mesh).material=mats.face===mats.side?g.mat:[g.mat,mats.side];
    node.mats.push(g.mat);disposables.push(g.mat);
   }
   if(def.id==='flap'){
    // Split-flap tile behind each letter, with the dark hinge line across the middle.
    const tile=new THREE.Group();
    const back=new THREE.Mesh(TILE,node.tileMat||(node.tileMat=new THREE.MeshStandardMaterial({color:'#121212',roughness:.7,metalness:.1,transparent:true,opacity:.94})));
    back.scale.set(gp.w*.94,gp.size*1.12,1);back.position.z=-gp.size*depthOf(def,ctx)-1;
    const hinge=new THREE.Mesh(TILE,node.hingeMat||(node.hingeMat=new THREE.MeshBasicMaterial({color:'#000000',transparent:true,opacity:.55})));
    hinge.scale.set(gp.w*.94,Math.max(1.5,gp.size*.018),1);hinge.position.z=1;
    tile.add(back,hinge);tile.position.set(gp.x-place.x+gp.w/2,gp.y-place.y+gp.size*.36,0);
    group.add(tile);g.tile=tile;
   }
   node.glyphs.push(g);
  });
  if(def.id==='stack'){
   const K=6;node.layerMats=[];
   for(let l=1;l<=K;l++){
    const c=l%2?def.palette.accent:def.palette.side;
    const m=new THREE.MeshBasicMaterial({color:mix(c,'#000000',l/(K*2.2)),transparent:true,depthWrite:false});
    disposables.push(m);node.layerMats.push([m]);node.mats.push(m);
    for(const g of node.glyphs){const src=g.mesh as THREE.Mesh;const copy=new THREE.Mesh(src.geometry,m);copy.scale.copy(src.scale);copy.renderOrder=-l;g.pivot.add(copy);g.layers!.push(copy)}
   }
  }
  if(def.id==='brutal'&&place.accent){
   const pm=new THREE.MeshBasicMaterial({color:def.palette.accent,transparent:true,side:THREE.DoubleSide});
   const pad=place.size*.12;
   const plate=new THREE.Mesh(new THREE.PlaneGeometry(1,1),pm);
   plate.userData={w:place.width+pad*2,h:place.size*.98,x:place.width/2,y:place.size*.36};
   plate.position.set(place.width/2,place.size*.36,-place.size*depthOf(def,ctx)-2);
   group.add(plate);node.plate=plate;disposables.push(pm,plate.geometry);node.mats.push(pm);
  }
  if(def.id==='editorial'){
   node.clip=new THREE.Plane(new THREE.Vector3(0,1,0),0);
   for(const m of node.mats)m.clippingPlanes=[node.clip];
  }
  if(node.tileMat){node.mats.push(node.tileMat,node.hingeMat!);disposables.push(node.tileMat,node.hingeMat!)}
  if(def.id==='rise'){
   // A window between two horizontal masks: words rise in from below it and leave through its top.
   node.clip=new THREE.Plane(new THREE.Vector3(0,1,0),0);node.clipTop=new THREE.Plane(new THREE.Vector3(0,-1,0),0);
   for(const m of node.mats)m.clippingPlanes=[node.clip,node.clipTop];
  }
  return node;
 });
 const extras:BeatScene['extras']={};
 if(def.id==='tunnel')extras.rings=buildRings(beat,def,ctx,root,disposables);
 if(def.id==='velocity')extras.streaks=buildStreaks(beat,def,ctx,root,disposables);
 if(def.id==='marker'){
  const m=new THREE.MeshBasicMaterial({color:def.palette.accent,transparent:true});
  const bar=new THREE.Mesh(TILE,m);bar.visible=false;block.add(bar);extras.bar=bar;disposables.push(m);
 }
 if(def.id==='editorial'){
  const m=new THREE.MeshBasicMaterial({color:def.palette.accent,transparent:true});
  const rule=new THREE.Mesh(new THREE.PlaneGeometry(1,1),m);
  const accent=L.words.find(w=>w.accent)||L.words[L.words.length-1];
  rule.userData={x0:L.box.x-bx,y:accent.y-by-accent.size*.32,w:Math.max(L.box.w*.5,accent.width*.8)};
  root.add(rule);extras.rule=rule;disposables.push(m,rule.geometry);
 }
 return {beat,def,root,block,words,extras,dispose:()=>disposables.forEach(d=>d.dispose())};
}

function buildRings(beat:Beat,def:StyleDef,ctx:Ctx,root:THREE.Group,disposables:{dispose:()=>void}[]){
 const face:Face=def.smallFace||def.face;
 const text=(beat.words.map(w=>w.word.replace(/[.,!?…;:]+$/,'')).join(' ')+'  •  ').toLocaleUpperCase('ru');
 const R=Math.max(ctx.W,ctx.H)*.62,size=Math.min(ctx.W,ctx.H)*.085;
 const rings:THREE.Mesh[]=[];
 const chars=[...text];
 for(let k=0;k<7;k++){
  const parts:THREE.BufferGeometry[]=[];
  let angle=hash(beat.seed,'ring',k)*Math.PI*2;
  const circumference=2*Math.PI*R;let travelled=0;
  while(travelled<circumference-size){
   for(const ch of chars){
    const out=glyphOutline(face,ch);const adv=(out?.advance??.5)*size;
    if(travelled+adv>circumference)break;
    const g=flatGlyph(face,ch);
    if(g){
     // Letters stand on the ring with their tops towards the centre, reading counter-clockwise.
     const copy=g.geometry.clone();
     const mid=angle+adv/(2*R);
     copy.applyMatrix4(new THREE.Matrix4().makeTranslation(Math.cos(mid)*R,Math.sin(mid)*R,0)
      .multiply(new THREE.Matrix4().makeRotationZ(mid+Math.PI/2))
      .multiply(new THREE.Matrix4().makeTranslation(-adv/2,-size*.36,0))
      .multiply(new THREE.Matrix4().makeScale(size,size,1)));
     parts.push(copy);
    }
    angle+=adv/R;travelled+=adv;
   }
  }
  if(!parts.length)continue;
  const merged=mergeGeometries(parts,false);parts.forEach(p=>p.dispose());
  const mat=new THREE.MeshBasicMaterial({color:k%2?def.palette.side:def.palette.accent,transparent:true,depthWrite:false,side:THREE.DoubleSide});
  const mesh=new THREE.Mesh(merged,mat);
  root.add(mesh);rings.push(mesh);disposables.push(merged,mat);
 }
 return rings;
}

function buildStreaks(beat:Beat,def:StyleDef,ctx:Ctx,root:THREE.Group,disposables:{dispose:()=>void}[]){
 const streaks:THREE.Mesh[]=[];
 const geo=new THREE.PlaneGeometry(1,1);disposables.push(geo);
 for(let i=0;i<16;i++){
  const m=new THREE.MeshBasicMaterial({color:i%3?def.palette.color:def.palette.accent,transparent:true,blending:THREE.AdditiveBlending,depthWrite:false});
  const s=new THREE.Mesh(geo,m);
  s.userData={y:(hash(beat.seed,'sy',i)-.5)*beat.layout.box.h*1.8,len:ctx.W*(.25+hash(beat.seed,'sl',i)*.55),th:2+hash(beat.seed,'st',i)*5,delay:hash(beat.seed,'sd',i)*.25,z:-hash(beat.seed,'sz',i)*900};
  root.add(s);streaks.push(s);disposables.push(m);
 }
 return streaks;
}

/* ------------------------------------------------------------------ update */

const TILE=new THREE.PlaneGeometry(1,1);
const tint=(m:THREE.Material|undefined,c:THREE.Color)=>{const s=m as THREE.MeshStandardMaterial;if(!s?.color)return;s.color.copy(c);if(s.emissive)s.emissive.copy(c)};
const CYR='БВГДЖЗИКЛМНПРСТУФХЦЧШЭЮЯ',LAT='ABCDEFGHJKLMNPQRSTUVWXYZ',DIG='0123456789';
/** A stand-in letter from the same script (Cyrillic, Latin or digits), chosen by a deterministic 0…1 value. */
const scrambleChar=(target:string,n:number)=>{const set=/\d/.test(target)?DIG:/[А-Яа-яЁё]/.test(target)?CYR:LAT;return set[Math.floor(n*set.length)%set.length]};
function swapChar(g:GlyphNode,ch:string,def:StyleDef,ctx:Ctx){
 if(g.shown===ch)return;
 const geo=glyphGeometry(g.place.face,ch,depthOf(def,ctx),def.bevel,def.shear??0,Math.PI/5);
 if(geo){(g.mesh as THREE.Mesh).geometry=geo.geometry;g.shown=ch}
}
const setOpacity=(node:WordNode,o:number)=>{for(const m of node.mats){if(m.userData.base===undefined)m.userData.base=(m as THREE.MeshBasicMaterial).opacity;(m as THREE.MeshBasicMaterial).opacity=m.userData.base*o;m.visible=o>.002}};

export function updateBeat(s:BeatScene,t:number,ctx:Ctx){
 const b=s.beat;
 const visible=t>=b.in-1e-4&&t<b.out;
 s.root.visible=visible;
 if(!visible)return;
 const A=amp(ctx,b),def=s.def,tm=def.timing,D=.25+1.5*ctx.settings.depth;
 const L=b.layout;
 const bx=L.box.x+L.box.w/2,by=L.box.y+L.box.h/2;
 s.root.position.set(bx,by,0);s.root.rotation.set(0,0,0);s.root.scale.setScalar(1);
 const life=progress(t,b.in,Math.max(.1,b.out-b.in));
 const exitP=(delay=0)=>progress(t,b.exitAt+delay*(b.outDur/tm.outDur),b.outDur);
 const accentLand=b.accent>=0?wordIn(b,b.accent)+tm.land:-9;
 const shock=b.accent>=0&&t>=accentLand?Math.exp(-(t-accentLand)*7)*(t-accentLand<1.2?1:0):0;
 const dir=b.dir;
 // A hyphenated word is two placed pieces of one spoken word: timing comes from the piece itself.
 const wIn=(w:WordNode)=>Math.max(b.in,w.place.start-tm.lead*.6);
 const mainC=color(def.palette.color),accentC=color(def.palette.accent);
 switch(b.style as StyleId){
  case 'rise':{
   for(const w of s.words){
    const t0=wIn(w),size=w.place.size;
    w.group.visible=t>=t0-.001;
    const x=power4In(exitP(w.k*.03));
    const base=s.root.position.y-by+w.place.y;
    w.clip!.set(new THREE.Vector3(0,1,0),-(base-size*.3));
    w.clipTop!.set(new THREE.Vector3(0,-1,0),base+size*1.02);
    for(const g of w.glyphs){
     const ge=Math.min(1.01,spring(t-(t0+g.j*tm.stagger),2.1,.84));
     g.pivot.rotation.set(0,0,0);
     g.mesh.position.set(0,-(1-ge)*size*1.1+x*size*1.16,0);
    }
    const lit=w.place.accent&&t>=w.place.start?expoOut(progress(t,w.place.start,.3)):0;
    tint(w.mats[0],mainC.clone().lerp(accentC,lit));
    setOpacity(w,1);
   }
   break;
  }
  case 'cascade':{
   // Waterfall entry: the phrase arrives as one accelerating wave (gaps shrink ×0.84), heavy words travel
   // further; the spoken word lights up; the exit peels off sideways in reading order.
   let delay=0,gap=.06;const sc=ctx.H/1920;
   for(const w of s.words){
    const n=[...w.place.text].length,heavy=w.place.accent||n>=7;
    const at=b.in+delay;delay+=gap;gap*=.84;
    const dur=(heavy?.2:n<=3?.12:.15)*1.7;
    const off=(heavy?78:n<=3?38:50)*sc*1.3*A;
    const e=power4Out(progress(t,at,dur));
    const xp=power4In(exitP(w.k*.022));
    w.group.visible=t>=at;
    w.group.position.set(w.place.x-bx-xp*ctx.W*.12*dir,w.place.y-by-(1-e)*off,0);
    setOpacity(w,1-clamp(xp/.3));
    const lit=t>=w.place.start?expoOut(progress(t,w.place.start,.12))*(1-clamp((t-w.place.end-.25)/.3)):0;
    tint(w.mats[0],mainC.clone().lerp(accentC,lit));
    for(const g of w.glyphs){g.pivot.rotation.set(0,0,0);g.mesh.position.set(0,0,0)}
   }
   break;
  }
  case 'focus':{
   // Rack focus: the phrase sits behind the focal plane and is pulled sharp (real depth of field from the
   // engine's aperture); on exit it falls back behind the focal plane and dissolves into bokeh.
   const e=expoOut(progress(t,b.in,tm.inDur*1.1));
   const x=power3In(exitP());
   s.root.position.z=(1-e)*-1400*D-x*900*D;
   s.root.scale.setScalar(1.05-.05*e);
   for(const w of s.words){
    w.group.visible=true;
    const spoken=progress(t,w.place.start-.06,.14);
    setOpacity(w,clamp(e*1.8)*(1-clamp(x*2))*(.72+.28*spoken));
    tint(w.mats[0],w.place.accent?mainC.clone().lerp(accentC,expoOut(spoken)):mainC);
    for(const g of w.glyphs){g.pivot.rotation.set(0,0,0);g.mesh.position.set(0,0,0)}
   }
   break;
  }
  case 'marker':{
   // One highlighter bar travels from word to word with the voice; the word on it turns to ink.
   const ink=color('#0B0B0B');const ws=s.words;
   for(const w of ws){
    const at=b.in+w.k*.03,e=power3Out(progress(t,at,tm.inDur)),xp=power3In(exitP(w.k*.02));
    w.group.visible=t>=at;
    w.group.position.set(w.place.x-bx,w.place.y-by-(1-e)*w.place.size*.22+xp*w.place.size*.15,0);
    setOpacity(w,clamp(e*1.5)*(1-xp));
    for(const g of w.glyphs){g.pivot.rotation.set(0,0,0);g.mesh.position.set(0,0,0)}
   }
   let a=-1;for(let i=0;i<ws.length;i++)if(t>=ws[i].place.start-.02)a=i;
   const bar=s.extras.bar!;
   const box=(w:WordNode)=>{const pad=w.place.size*.16;return {x:w.place.x-bx-pad,w:w.place.width+pad*2,y:w.place.y-by+w.place.size*.34,h:w.place.size*1.04}};
   if(a<0){bar.visible=false;ws.forEach(w=>tint(w.mats[0],mainC));break}
   const cur=box(ws[a]);const u=power3Out(progress(t,ws[a].place.start-.02,.17));
   const prev=a>0?box(ws[a-1]):{...cur,w:0};
   const xs=power3In(exitP());
   const bw=lerp(prev.w,cur.w,u),left=lerp(prev.x,cur.x,u)+bw*xs,width=Math.max(.001,bw*(1-xs));
   bar.visible=width>.5;
   bar.scale.set(width,lerp(prev.h,cur.h,u),1);
   bar.position.set(left+width/2,lerp(prev.y,cur.y,u),-ws[a].place.size*.12);
   ws.forEach((w,i)=>tint(w.mats[0],mainC.clone().lerp(ink,(i===a?u:i===a-1?1-u:0)*(1-xs))));
   break;
  }
  case 'flap':{
   // Split-flap board: every letter flips through a few stand-ins of its own script and lands on itself.
   const flipDur=.075;
   for(const w of s.words){
    const x=power3In(exitP(w.k*.03));
    setOpacity(w,1-clamp(x*1.2));
    for(const g of w.glyphs){
     const local=t-(wIn(w)+g.j*tm.stagger),flips=w.place.accent?4:3;
     g.pivot.visible=local>=0;if(g.tile)g.tile.visible=local>=-.02;
     g.mesh.position.set(0,0,0);
     if(local<0)continue;
     const k=Math.floor(local/flipDur);
     if(k<flips)swapChar(g,scrambleChar(g.place.char,hash(b.seed,g.place.i,k)),def,ctx);
     else swapChar(g,g.place.char,def,ctx);
     const f=k<=flips?(local-Math.min(k,flips)*flipDur)/flipDur:1;
     g.pivot.rotation.set(-(1-power3Out(clamp(f)))*Math.PI/2+x*Math.PI/2,0,0);
     tint(g.mat,w.place.accent&&k>=flips?accentC:mainC);
    }
   }
   break;
  }
  case 'decode':{
   // Letters cycle through random stand-ins at 24 per second and lock one after another with a short flash;
   // on exit they dissolve back into noise.
   for(const w of s.words){
    const t0=wIn(w),xs=exitP(w.k*.03);
    setOpacity(w,1-clamp((xs-.5)*2));
    for(const g of w.glyphs){
     const st=t0+g.j*tm.stagger,lock=st+.16+g.j*.012+(w.place.accent?.14:0);
     g.pivot.visible=t>=st;g.pivot.rotation.set(0,0,0);g.mesh.position.set(0,0,0);
     if(t<st)continue;
     const scrambling=t<lock||hash(g.place.i,'out')<xs*1.4;
     swapChar(g,scrambling?scrambleChar(g.place.char,hash(b.seed,g.place.i,Math.floor(t*24))):g.place.char,def,ctx);
     tint(g.mat,mainC.clone().lerp(accentC,scrambling?1:1-expoOut(progress(t,lock,.35))));
     if(g.mat&&scrambling)g.mat.opacity*=.72;
    }
   }
   break;
  }
  case 'monumental':{
   s.root.rotation.y=lerp(-.26,-.07,sineInOut(life))*A*dir;
   s.root.rotation.x=lerp(.16,.05,sineInOut(life))*A;
   s.root.position.z=lerp(-90,30,sineInOut(life))*A*D;
   s.root.position.x+=wobble(t,b.seed)*14*shock*A;s.root.position.y+=wobble(t+3,b.seed)*14*shock*A;
   for(const w of s.words){
    const x=power3In(exitP(w.k*.03));
    setOpacity(w,1-clamp(x*1.4));
    const active=t>=w.place.start&&t<w.place.end;
    w.group.position.z=(active?.06:0)*w.place.size*D;
    for(const g of w.glyphs){
     const t0=wIn(w)+g.j*tm.stagger;
     const e=spring(t-t0,1.5,.62);
     const size=g.place.size;
     g.pivot.visible=t>=t0;
     g.pivot.rotation.set(-(1-e)*1.45*Math.min(1.2,A)+x*1.1,0,0);
     g.pivot.position.z=(1-e)*-size*.8*D+x*size*.6;
     g.mesh.position.y=(1-e)*-size*.32+x*size*.22;
    }
   }
   break;
  }
  case 'chrome':{
   s.root.rotation.y=Math.sin(t*.7+b.seed*6)*.13*A;s.root.rotation.x=Math.sin(t*.5+b.seed*3)*.06*A;
   for(const w of s.words){
    const t0=wIn(w);
    const e=expoOut(progress(t,t0,tm.inDur));
    const x=power3In(exitP(w.k*.04));
    setOpacity(w,clamp(e*2.5)*(1-clamp(x*1.3)));
    w.u.uWave.value=(1-e)*.06*A+.008+x*.12;w.u.uTime.value=t;
    w.group.position.z=(1-e)*-w.place.size*2.2*A*D+(t>=w.place.start&&t<w.place.end?w.place.size*.05:0);
    w.group.scale.setScalar(lerp(.72,1,e)*(1+shock*.05*(w.place.accent?1:0)));
    w.group.visible=t>=t0;
    for(const g of w.glyphs){const ge=expoOut(progress(t,t0+g.j*tm.stagger,tm.inDur));g.pivot.rotation.set(0,(1-ge)*1.1*dir,0);g.mesh.position.y=-x*g.place.size*.35}
   }
   break;
  }
  case 'brutal':{
   s.root.rotation.y=(1-expoOut(progress(t,b.in,.6)))*.25*dir*A;
   const travel=ctx.W*.12*A;
   for(const w of s.words){
    const t0=wIn(w);
    const e=power4Out(progress(t,t0,tm.inDur));
    const xp=power4In(exitP(w.place.line*.022));
    w.group.visible=t>=t0;
    w.group.position.x=w.place.x-bx+(1-e)*travel*dir+xp*travel*dir;
    w.group.scale.set(1+(1-e)*.22+xp*.18,1,1);
    setOpacity(w,clamp(1-xp/.3));
    if(w.plate){
     const pe=expoOut(progress(t,t0+.04,.28));
     const d=w.plate.userData;
     w.plate.scale.set(Math.max(.001,d.w*pe),d.h,1);
     w.plate.position.x=dir>0?d.x-d.w/2+d.w*pe/2:d.x+d.w/2-d.w*pe/2;
    }
    for(const g of w.glyphs){g.pivot.rotation.set(0,0,0);g.mesh.position.set(0,0,0)}
   }
   break;
  }
  case 'tunnel':{
   const fly=progress(t,b.in,Math.max(.4,b.out-b.in));
   const exitAll=power3In(exitP());
   const spacing=900*D;
   (s.extras.rings||[]).forEach((ring,k)=>{
    const z=-(k+1)*spacing+(t-b.in)*1100*A+exitAll*2400;
    ring.position.z=z;ring.rotation.z=(k%2?1:-1)*(t-b.in)*.35+k*.4;
    const near=clamp((z+spacing*.2)/(spacing*1.4));const far=clamp((z+spacing*7)/(spacing*3));
    (ring.material as THREE.MeshBasicMaterial).opacity=.4*(1-near)*far*clamp(progress(t,b.in,.35))*(ctx.settings.avoid_faces?.85:1);
   });
   void fly;
   for(const w of s.words){
    const t0=wIn(w)-.12;
    const e=expoOut(progress(t,t0,tm.inDur));
    const x=power3In(exitP(w.k*.03));
    w.group.visible=t>=t0;
    w.group.position.z=(1-e)*-5200*D+x*3000;
    w.group.rotation.z=(1-e)*.5*dir;
    setOpacity(w,clamp(e*3)*(1-clamp(x*1.6)));
    for(const g of w.glyphs){g.pivot.rotation.set(0,0,0);g.mesh.position.set(0,0,0)}
   }
   break;
  }
  case 'shatter':{
   s.root.position.x+=wobble(t,b.seed)*10*shock*A;s.root.position.y+=wobble(t+2,b.seed)*10*shock*A;
   for(const w of s.words){
    const t0=wIn(w);
    const assemble=1-power3Out(progress(t,t0,tm.inDur*(w.place.accent?.75:1)));
    const x=exitP(w.k*.05);
    w.u.uProg.value=assemble*1.15+power3Out(x)*1.6;
    w.u.uDist.value=(.9+1.6*A)*D;
    w.group.visible=t>=t0;
    setOpacity(w,clamp((1-assemble)*2.2)*(1-clamp((x-.45)/.55)));
    w.group.position.z=(t>=w.place.start&&t<w.place.end?.05:0)*w.place.size;
    for(const g of w.glyphs){g.pivot.rotation.set(0,0,0);g.mesh.position.set(0,0,0)}
   }
   break;
  }
  case 'editorial':{
   s.root.position.y+=lerp(-6,8,sineInOut(life));
   const x=power3Out(exitP());
   for(const w of s.words){
    const t0=wIn(w);
    const e=expoOut(progress(t,t0,tm.inDur));
    w.group.visible=t>=t0;
    setOpacity(w,clamp(e*4)*(1-x));
    const size=w.place.size;
    // Mask reveal: the word rises out of a line just below its baseline.
    const worldBase=s.root.position.y-by+w.place.y-size*.3;
    w.clip!.set(new THREE.Vector3(0,1,0),-worldBase);
    for(const g of w.glyphs){
     const ge=expoOut(progress(t,t0+g.j*(w.place.accent?tm.stagger*.6:tm.stagger*.15),tm.inDur));
     g.mesh.position.y=-(1-ge)*size*1.15-x*size*.12;
     g.pivot.rotation.set(0,0,0);
    }
   }
   const rule=s.extras.rule!;const d=rule.userData;
   const re=expoOut(progress(t,b.in+.15,1.2))*(1-power3In(exitP()));
   rule.scale.set(Math.max(.001,d.w*re),Math.max(1.5,ctx.H/1300),1);rule.position.set(d.x0+d.w*re/2,d.y,0);
   (rule.material as THREE.MeshBasicMaterial).opacity=.9*re;
   break;
  }
  case 'inflate':{
   s.root.rotation.y=Math.sin(t*.9+b.seed*5)*.1*A;
   for(const w of s.words){
    const x=power3In(exitP(w.k*.04));
    setOpacity(w,1-clamp(x*x*1.5));
    for(const g of w.glyphs){
     const t0=wIn(w)+g.j*tm.stagger;
     const p=spring(t-t0,1.9,.3);
     const v=springVelocity(t-t0,1.9,.3);
     const sy=1+clamp(v*.07*A,-.3,.4);
     const settle=clamp((t-t0-.6)/.6);
     g.pivot.visible=t>=t0;
     const sx=Math.max(.001,p)/Math.sqrt(sy)*(1+x*.35),syy=Math.max(.001,p)*sy*(1-x*.92);
     g.pivot.scale.set(sx,Math.max(.001,syy),Math.max(.001,p));
     g.pivot.rotation.set(0,0,Math.sin((t-t0)*3.2+g.r*6)*.06*settle*A);
     g.mesh.position.y=(1-clamp(p))*-g.place.size*.25+Math.sin((t-t0)*2.6+g.j)*g.place.size*.025*settle*A;
    }
   }
   break;
  }
  case 'velocity':{
   for(const w of s.words){
    const t0=wIn(w);
    const e=power4Out(progress(t,t0,tm.inDur));
    const x=power4In(exitP(w.k*.03));
    w.group.visible=t>=t0;
    const drift=Math.max(0,t-(t0+tm.inDur))*22*dir*A;
    w.group.position.x=w.place.x-bx-(1-e)*ctx.W*1.05*dir*A+drift+x*ctx.W*.25*dir;
    w.group.position.z=(1-e)*-2200*A*D+x*3400;
    w.group.scale.set(1+(1-e)*.4,1,1);
    setOpacity(w,clamp(e*3)*(1-clamp(x*1.2)));
    for(const g of w.glyphs){g.pivot.rotation.set(0,0,0);g.mesh.position.set(0,0,0)}
   }
   for(const st of s.extras.streaks||[]){
    const d=st.userData;const sp=progress(t,b.in+d.delay,.55);
    st.visible=sp>0&&sp<1;
    st.scale.set(d.len,d.th,1);
    st.position.set((lerp(1.2,-1.2,power3Out(sp)))*ctx.W*dir*-1,d.y,d.z);
    (st.material as THREE.MeshBasicMaterial).opacity=Math.sin(Math.PI*sp)*.55*A;
   }
   break;
  }
  case 'stack':{
   s.root.rotation.y=Math.sin(t*.55+b.seed*4)*.32*A;s.root.rotation.x=.14*A+Math.sin(t*.4)*.05*A;
   for(const w of s.words){
    const t0=wIn(w);
    const x=power3In(exitP(w.k*.04));
    const e=expoOut(progress(t,t0,tm.inDur));
    w.group.visible=t>=t0;
    setOpacity(w,clamp(e*3)*(1-clamp(x*1.3)));
    for(const g of w.glyphs){
     g.pivot.rotation.set(0,0,0);g.mesh.position.set(0,0,0);
     const size=g.place.size;
     g.layers?.forEach((layer,li)=>{
      const l=li+1;
      const le=expoOut(progress(t,t0+(7-l)*.035,tm.inDur));
      layer.position.set(0,-l*size*.045*D,-(l*size*.26*D)*le*(1-x)-(1-le)*1400);
      layer.visible=le>0;
     });
    }
    w.layerMats?.forEach((m,li)=>{(m[0] as THREE.MeshBasicMaterial).opacity=(1-(li+1)/8)*.55*clamp(e*3)*(1-clamp(x*1.3))});
   }
   break;
  }
  case 'holo':{
   s.root.rotation.y=Math.sin(t*.8+b.seed*5)*.16*A;s.root.position.y+=Math.sin(t*1.3+b.seed)*6*A;
   for(const w of s.words){
    const t0=wIn(w);
    const e=expoOut(progress(t,t0,tm.inDur));
    const x=power3In(exitP(w.k*.03));
    const glitching=t-t0<.32;
    const flick=glitching?(hash(Math.floor(t*30),w.k,b.seed)>.35?1:.25):1;
    w.group.visible=t>=t0;
    setOpacity(w,clamp(e*2)*flick*(1-x));
    w.group.position.z=(1-e)*-260*D+(t>=w.place.start&&t<w.place.end?w.place.size*.06:0);
    w.group.scale.set(1,Math.max(.001,lerp(.04,1,e)*(1-x*.96)),1);
    for(const g of w.glyphs){
     const jitter=glitching?(hash(Math.floor(t*30),g.place.i)-.5)*g.place.size*.22*A:0;
     g.mesh.position.set(jitter,0,0);g.pivot.rotation.set(0,0,0);
    }
   }
   break;
  }
 }
}
