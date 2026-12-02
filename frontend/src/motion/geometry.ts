// Glyph geometry cache: one extruded/bevelled mesh per (face, character, depth, bevel, shear).
// Geometry is centred on the glyph's box with the front cap at z = 0 so letters rotate about their centre.
import * as THREE from 'three';
import {toCreasedNormals} from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {glyphOutline,resolveFace,type Face} from './fonts';

export type GlyphGeo={geometry:THREE.BufferGeometry;center:THREE.Vector2;size:THREE.Vector2;depth:number};
const cache=new Map<string,GlyphGeo|null>();
const flatCache=new Map<string,GlyphGeo|null>();
const shardCache=new WeakMap<THREE.BufferGeometry,THREE.BufferGeometry>();
const edgeCache=new WeakMap<THREE.BufferGeometry,THREE.EdgesGeometry>();
const q=(v:number,step=.01)=>Math.round(v/step)*step;

export function glyphGeometry(face:Face,char:string,depth:number,bevel:{size:number;thickness:number;segments:number}|null,shear=0,crease=Math.PI/5):GlyphGeo|null{
 const f=resolveFace(face);
 const key=`${f.font}-${f.weight}-${f.italic?1:0}|${char}|${q(depth,.02)}|${bevel?`${bevel.size}/${bevel.thickness}/${bevel.segments}`:'-'}|${q(shear)}|${q(crease)}`;
 if(cache.has(key))return cache.get(key)!;
 const outline=glyphOutline(face,char);
 if(!outline)return null; // font not loaded yet (never cached) or missing glyph (fallback path)
 if(outline.empty){cache.set(key,null);return null}
 const d=Math.max(.004,q(depth,.02));
 let geometry:THREE.BufferGeometry=new THREE.ExtrudeGeometry(outline.shapes,{depth:d,curveSegments:6,steps:1,bevelEnabled:!!bevel,
  bevelSize:bevel?.size??0,bevelThickness:bevel?.thickness??0,bevelSegments:bevel?.segments??1,bevelOffset:0});
 const thick=bevel?.thickness??0;
 const cx=(outline.box.x0+outline.box.x1)/2,cy=(outline.box.y0+outline.box.y1)/2;
 geometry.translate(-cx,-cy,-(d+thick));
 if(shear){const m=new THREE.Matrix4().makeShear(0,0,shear,0,0,0);geometry.applyMatrix4(m)}
 // Smooth bevels, crisp letter corners.
 geometry=toCreasedNormals(geometry,crease);
 geometry.computeBoundingSphere();
 const result={geometry,center:new THREE.Vector2(cx,cy),size:new THREE.Vector2(outline.box.x1-outline.box.x0,outline.box.y1-outline.box.y0),depth:d+2*thick};
 cache.set(key,result);
 return result;
}

/** Flat glyph (tunnel rings): no extrusion, origin on the baseline at the left edge. */
export function flatGlyph(face:Face,char:string):GlyphGeo|null{
 const f=resolveFace(face);const key=`${f.font}-${f.weight}-${f.italic?1:0}|${char}`;
 if(flatCache.has(key))return flatCache.get(key)!;
 const outline=glyphOutline(face,char);
 if(!outline)return null;
 if(outline.empty){flatCache.set(key,null);return null}
 const geometry=new THREE.ShapeGeometry(outline.shapes,5);
 const result={geometry,center:new THREE.Vector2(0,0),size:new THREE.Vector2(outline.advance,1),depth:0};
 flatCache.set(key,result);
 return result;
}

/** Triangle soup with per-triangle centroid, direction and spin for the Shatter shader. */
export function shardGeometry(base:THREE.BufferGeometry,seed:number):THREE.BufferGeometry{
 let g=shardCache.get(base);
 if(g)return g;
 g=base.index?base.toNonIndexed():base.clone();
 const pos=g.getAttribute('position') as THREE.BufferAttribute;
 const n=pos.count;
 const centroid=new Float32Array(n*3),dir=new Float32Array(n*3),spin=new Float32Array(n);
 let s=Math.floor(seed*1e6)+1;const rnd=()=>{s^=s<<13;s^=s>>>17;s^=s<<5;return ((s>>>0)%10000)/10000};
 for(let i=0;i<n;i+=3){
  const cx=(pos.getX(i)+pos.getX(i+1)+pos.getX(i+2))/3,cy=(pos.getY(i)+pos.getY(i+1)+pos.getY(i+2))/3,cz=(pos.getZ(i)+pos.getZ(i+1)+pos.getZ(i+2))/3;
  const a=rnd()*Math.PI*2,r=.6+rnd()*1.4;
  const dx=Math.cos(a)*r+cx*1.6,dy=Math.sin(a)*r+cy*1.6,dz=.4+rnd()*2.2;
  const sp=(rnd()-.5)*14;
  for(let k=0;k<3;k++){centroid.set([cx,cy,cz],(i+k)*3);dir.set([dx,dy,dz],(i+k)*3);spin[i+k]=sp}
 }
 g.setAttribute('aCentroid',new THREE.BufferAttribute(centroid,3));
 g.setAttribute('aDir',new THREE.BufferAttribute(dir,3));
 g.setAttribute('aSpin',new THREE.BufferAttribute(spin,1));
 shardCache.set(base,g);
 return g;
}

export function edgeGeometry(base:THREE.BufferGeometry){
 let e=edgeCache.get(base);
 if(!e){e=new THREE.EdgesGeometry(base,28);edgeCache.set(base,e)}
 return e;
}
