// Motion 3D renderer: one class for the live preview, the style cards and the export.
// render(t) is a pure function of t: shutter sub-frames (true motion blur), bloom and a transparent result.
import * as THREE from 'three';
import {RoomEnvironment} from 'three/examples/jsm/environments/RoomEnvironment.js';
import {loadFace,type Face} from './fonts';
import {STYLES,STYLE_ORDER,resolveStyle} from './styles';
import {buildTimeline} from './timeline';
import {buildBeat,updateBeat,type BeatScene,type Ctx,type Env} from './scene';
import type {Spec,StyleId,Timeline} from './types';

const VERT=`in vec3 position;in vec2 uv;out vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}`;
const quad=(frag:string,uniforms:Record<string,THREE.IUniform>)=>new THREE.RawShaderMaterial({glslVersion:THREE.GLSL3,vertexShader:VERT,
 fragmentShader:'precision highp float;in vec2 vUv;out vec4 outColor;\n'+frag,uniforms,depthTest:false,depthWrite:false,transparent:false});

/** Every face the given settings can use (Smart mixes all styles). */
export function facesFor(spec:Pick<Spec,'motion'>):Face[]{
 const ids:StyleId[]=spec.motion.style==='smart'?STYLE_ORDER:[spec.motion.style];
 const faces:Face[]=[];
 for(const id of ids){const d=resolveStyle(id,spec.motion);faces.push(d.face);if(d.accentFace)faces.push(d.accentFace);if(d.smallFace)faces.push(d.smallFace)}
 return faces;
}
export const loadFonts=(spec:Pick<Spec,'motion'>)=>Promise.all(facesFor(spec).map(loadFace));

function chromeEnvironment(renderer:THREE.WebGLRenderer){
 // A studio sky for liquid metal: blue sky, hard white horizon, warm dark ground and three softboxes.
 const scene=new THREE.Scene();
 const sky=new THREE.Mesh(new THREE.SphereGeometry(50,64,32),new THREE.ShaderMaterial({side:THREE.BackSide,depthWrite:false,
  vertexShader:'varying vec3 vP;void main(){vP=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
  fragmentShader:`varying vec3 vP;void main(){float y=vP.y;vec3 skyTop=vec3(.05,.12,.32),skyLow=vec3(.55,.75,1.),horizon=vec3(2.2),groundHi=vec3(.32,.24,.2),groundLow=vec3(.03,.025,.02);
   vec3 c=y>0.?mix(skyLow,skyTop,pow(y,.6)):mix(groundHi,groundLow,pow(-y,.5));c=mix(c,horizon,exp(-abs(y)*38.));gl_FragColor=vec4(c,1.);}`}));
 scene.add(sky);
 const box=(x:number,y:number,z:number,w:number,h:number,i:number)=>{const m=new THREE.Mesh(new THREE.PlaneGeometry(w,h),new THREE.MeshBasicMaterial({color:new THREE.Color(i,i,i)}));m.position.set(x,y,z);m.lookAt(0,0,0);scene.add(m)};
 box(-20,25,20,18,6,6);box(28,8,-10,8,26,4);box(0,-6,-30,30,3,3);
 const pmrem=new THREE.PMREMGenerator(renderer);
 const tex=pmrem.fromScene(scene,.03).texture;
 pmrem.dispose();
 return tex;
}

export type EngineMode='preview'|'export';

export class MotionEngine{
 readonly renderer:THREE.WebGLRenderer;
 readonly canvas:HTMLCanvasElement;
 private scene=new THREE.Scene();
 private camera:THREE.PerspectiveCamera;
 private env:Env;
 private rtScene!:THREE.WebGLRenderTarget;private rtAccum!:THREE.WebGLRenderTarget;private rtA!:THREE.WebGLRenderTarget;private rtB!:THREE.WebGLRenderTarget;private rtOut?:THREE.WebGLRenderTarget;
 private quadScene=new THREE.Scene();private quadCamera=new THREE.OrthographicCamera(-1,1,1,-1,0,1);private quadMesh:THREE.Mesh;
 private mAccum:THREE.RawShaderMaterial;private mBright:THREE.RawShaderMaterial;private mBlur:THREE.RawShaderMaterial;private mOut:THREE.RawShaderMaterial;
 private timelines=new Map<string,{timeline:Timeline;spec:Spec;scenes:Map<string,BeatScene>;used:number}>();
 private current:string|null=null;
 private pixelW=1;private pixelH=1;private worldW=1080;private worldH=1920;
 private stamp=0;
 constructor(readonly mode:EngineMode,canvas?:HTMLCanvasElement){
  this.canvas=canvas||document.createElement('canvas');
  this.renderer=new THREE.WebGLRenderer({canvas:this.canvas,alpha:true,antialias:false,premultipliedAlpha:true,preserveDrawingBuffer:mode==='export',powerPreference:'high-performance'});
  this.renderer.setClearColor(0x000000,0);
  this.renderer.localClippingEnabled=true;
  this.renderer.autoClear=false;
  this.camera=new THREE.PerspectiveCamera(28,9/16,10,40000);
  const pmrem=new THREE.PMREMGenerator(this.renderer);
  this.env={room:pmrem.fromScene(new RoomEnvironment(),.04).texture,chrome:chromeEnvironment(this.renderer)};
  pmrem.dispose();
  this.scene.environment=this.env.room;
  const hemi=new THREE.HemisphereLight(0xffffff,0x2a2a36,.9);
  const key=new THREE.DirectionalLight(0xffffff,2.6);key.position.set(-.55,.9,1);
  const rim=new THREE.DirectionalLight(0xa8dcff,1.8);rim.position.set(.85,.35,-.7);
  const fill=new THREE.DirectionalLight(0xfff1e0,.7);fill.position.set(.7,-.45,1);
  this.scene.add(hemi,key,rim,fill);
  this.mAccum=quad('uniform sampler2D tSrc;uniform float uWeight;void main(){outColor=texture(tSrc,vUv)*uWeight;}',{tSrc:{value:null},uWeight:{value:1}});
  this.mAccum.blending=THREE.CustomBlending;this.mAccum.blendSrc=THREE.OneFactor;this.mAccum.blendDst=THREE.OneFactor;this.mAccum.blendSrcAlpha=THREE.OneFactor;this.mAccum.blendDstAlpha=THREE.OneFactor;this.mAccum.transparent=true;
  this.mBright=quad(`uniform sampler2D tSrc;void main(){vec4 c=texture(tSrc,vUv);float l=max(c.r,max(c.g,c.b));float k=smoothstep(.62,1.15,l);outColor=vec4(c.rgb*k,0.);}`,{tSrc:{value:null}});
  this.mBlur=quad(`uniform sampler2D tSrc;uniform vec2 uStep;void main(){vec3 s=texture(tSrc,vUv).rgb*.227;
   s+=texture(tSrc,vUv+uStep*1.385).rgb*.316;s+=texture(tSrc,vUv-uStep*1.385).rgb*.316;s+=texture(tSrc,vUv+uStep*3.231).rgb*.07;s+=texture(tSrc,vUv-uStep*3.231).rgb*.07;outColor=vec4(s,0.);}`,{tSrc:{value:null},uStep:{value:new THREE.Vector2()}});
  // Premultiplied linear in; sRGB out, premultiplied for the canvas or straight alpha for FFmpeg.
  this.mOut=quad(`uniform sampler2D tSrc;uniform sampler2D tBloom;uniform float uBloom;uniform bool uStraight;uniform bool uFlip;
   vec3 enc(vec3 c){return mix(c*12.92,1.055*pow(c,vec3(1./2.4))-.055,step(.0031308,c));}
   void main(){vec2 uv=uFlip?vec2(vUv.x,1.-vUv.y):vUv;vec4 c=texture(tSrc,uv);vec3 g=texture(tBloom,uv).rgb*uBloom;
    vec3 rgb=c.rgb+g;float a=clamp(max(c.a,max(g.r,max(g.g,g.b))*.85),0.,1.);
    vec3 s=a>1e-4?rgb/a:vec3(0.);s=s/(1.+max(vec3(0.),s-1.)*.6);s=enc(clamp(s,0.,1.));
    outColor=uStraight?vec4(s,a):vec4(s*a,a);}`,{tSrc:{value:null},tBloom:{value:null},uBloom:{value:0},uStraight:{value:false},uFlip:{value:false}});
  this.quadMesh=new THREE.Mesh(new THREE.PlaneGeometry(2,2),this.mOut);this.quadScene.add(this.quadMesh);
  this.setSize(1,1);
 }

 /** Pixel size of the drawing buffer; the world stays in output pixels (spec width × height). */
 setSize(w:number,h:number){
  w=Math.max(1,Math.round(w));h=Math.max(1,Math.round(h));
  if(w===this.pixelW&&h===this.pixelH&&this.rtScene)return;
  this.pixelW=w;this.pixelH=h;
  this.renderer.setPixelRatio(1);this.renderer.setSize(w,h,false);
  for(const rt of [this.rtScene,this.rtAccum,this.rtA,this.rtB,this.rtOut])rt?.dispose();
  // Half-float keeps motion-blur accumulation clean; 8-bit is the fallback for GPUs without float targets.
  const ext=this.renderer.extensions;
  const type=ext.has('EXT_color_buffer_half_float')||ext.has('EXT_color_buffer_float')?THREE.HalfFloatType:THREE.UnsignedByteType;
  const opts={type,depthBuffer:false};
  this.rtScene=new THREE.WebGLRenderTarget(w,h,{type,samples:4});
  this.rtAccum=new THREE.WebGLRenderTarget(w,h,opts);
  const hw=Math.max(1,w>>1),hh=Math.max(1,h>>1);
  this.rtA=new THREE.WebGLRenderTarget(hw,hh,opts);this.rtB=new THREE.WebGLRenderTarget(hw,hh,opts);
  this.rtOut=this.mode==='export'?new THREE.WebGLRenderTarget(w,h,{type:THREE.UnsignedByteType,depthBuffer:false}):undefined;
 }

 /** Prepare a spec (fonts + timeline). Several specs stay cached so style cards can switch instantly. */
 async setSpec(spec:Spec,key=JSON.stringify(spec)){
  await loadFonts(spec);
  let entry=this.timelines.get(key);
  if(!entry){
   entry={timeline:buildTimeline(spec),spec,scenes:new Map(),used:++this.stamp};
   this.timelines.set(key,entry);
   // Keep a bounded set of timelines; the preview engine must hold every style card at once (17 today),
   // otherwise evicted cards never draw again. Drop the least recently used with their meshes.
   if(this.timelines.size>(this.mode==='preview'?32:12)){const old=[...this.timelines.entries()].filter(([k])=>k!==key).sort((a,b)=>a[1].used-b[1].used)[0];if(old){this.dropScenes(old[1].scenes);this.timelines.delete(old[0])}}
  }
  entry.used=++this.stamp;
  this.current=key;
  this.worldW=spec.width;this.worldH=spec.height;
  return entry.timeline;
 }
 get timeline(){return this.current?this.timelines.get(this.current)?.timeline??null:null}
 /** Switch to an already prepared spec without waiting (style cards). */
 use(key:string){const e=this.timelines.get(key);if(!e)return false;e.used=++this.stamp;this.current=key;this.worldW=e.spec.width;this.worldH=e.spec.height;return true}

 private dropScenes(scenes:Map<string,BeatScene>){for(const s of scenes.values()){this.scene.remove(s.root);s.dispose()}scenes.clear()}

 private ctx(spec:Spec):Ctx{return {settings:spec.motion,W:spec.width,H:spec.height,env:this.env}}

 /** Pose the scene at time t: only beats on screen are attached; the rest are built lazily and recycled. */
 private pose(t:number,entry:{timeline:Timeline;spec:Spec;scenes:Map<string,BeatScene>}){
  const ctx=this.ctx(entry.spec);
  for(const child of [...this.scene.children])if(child.userData.beat)this.scene.remove(child);
  for(const beat of entry.timeline.beats){
   if(t<beat.in-.05||t>beat.out+.05)continue;
   let s=entry.scenes.get(beat.id);
   if(!s){s=buildBeat(beat,ctx);s.root.userData.beat=beat.id;entry.scenes.set(beat.id,s)}
   updateBeat(s,t,ctx);
   this.scene.add(s.root);
  }
  // Recycle meshes of beats far from now (scrubbing back simply rebuilds them).
  if(entry.scenes.size>14)for(const [id,s] of entry.scenes){if(t<s.beat.in-4||t>s.beat.out+4){s.dispose();entry.scenes.delete(id)}}
  this.scene.environmentRotation.set(0,t*.32,0);
 }

 private activeBloomBlur(t:number,timeline:Timeline){
  let bloom=0,blur=0,dof=0;
  for(const b of timeline.beats){if(t<b.in||t>b.out)continue;const d=STYLES[b.style];bloom=Math.max(bloom,d.bloom);blur=Math.max(blur,d.blur*(b.role==='rail'?.7:1));dof=Math.max(dof,d.dof??0)}
  return {bloom,blur,dof};
 }

 /** Thin-lens depth of field: the camera moves over the aperture disc (golden-angle spiral, deterministic)
  * while an off-axis frustum keeps the z = 0 plane fixed, so only objects off that plane blur. */
 private lens(i:number,n:number,radius:number){
  const cam=this.camera,D=(this.worldH/2)/Math.tan(THREE.MathUtils.degToRad(cam.fov/2));
  const r=n>1?radius*Math.sqrt((i+.5)/n):0,a=i*2.399963;
  const dx=Math.cos(a)*r,dy=Math.sin(a)*r;
  cam.position.set(dx,dy,D);cam.rotation.set(0,0,0);cam.updateMatrixWorld();
  const top=cam.near*Math.tan(THREE.MathUtils.degToRad(cam.fov/2)),right=top*cam.aspect;
  const sx=dx*cam.near/D,sy=dy*cam.near/D;
  cam.projectionMatrix.makePerspective(-right-sx,right-sx,top-sy,-top-sy,cam.near,cam.far);
  cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
 }

 private draw(material:THREE.Material,target:THREE.WebGLRenderTarget|null,clear=true){
  this.quadMesh.material=material;
  this.renderer.setRenderTarget(target);
  if(clear)this.renderer.clear(true,true,true);
  this.renderer.render(this.quadScene,this.quadCamera);
 }

 /** Draw the frame at time t. Preview → the canvas; export → the readback target (call readFrame()). */
 render(t:number,opts:{samples?:number}={}){
  const entry=this.current?this.timelines.get(this.current):null;
  const r=this.renderer;
  if(!entry){r.setRenderTarget(null);r.clear(true,true,true);return}
  const {spec,timeline}=entry;
  const cam=this.camera;
  cam.aspect=this.worldW/this.worldH;cam.fov=28;
  cam.position.set(0,0,(this.worldH/2)/Math.tan(THREE.MathUtils.degToRad(cam.fov/2)));
  cam.near=10;cam.far=cam.position.z+30000;cam.lookAt(0,0,0);cam.updateProjectionMatrix();
  const {bloom,blur,dof}=this.activeBloomBlur(t,timeline);
  const wantBlur=spec.motion.motion_blur&&blur>0;
  let samples=wantBlur?(opts.samples??(this.mode==='export'?(blur>.7?10:blur>.4?7:5):3)):1;
  // Depth of field needs enough lens positions to read as a smooth defocus, not as ghost copies.
  const aperture=dof*(.6+.6*spec.motion.intensity);
  if(aperture>0)samples=Math.max(samples,opts.samples?Math.max(opts.samples,4):this.mode==='export'?16:8);
  const shutter=(.35+.75*blur)/spec.fps;
  let source:THREE.Texture;
  if(samples>1){
   r.setRenderTarget(this.rtAccum);r.clear(true,true,true);
   for(let i=0;i<samples;i++){
    const ti=wantBlur?t+(i/(samples-1)-.5)*shutter:t;
    if(aperture>0)this.lens(i,samples,aperture);
    this.pose(ti,entry);
    r.setRenderTarget(this.rtScene);r.clear(true,true,true);r.render(this.scene,cam);
    this.mAccum.uniforms.tSrc.value=this.rtScene.texture;this.mAccum.uniforms.uWeight.value=1/samples;
    this.draw(this.mAccum,this.rtAccum,false);
   }
   source=this.rtAccum.texture;
   if(aperture>0)this.lens(0,1,0);
  }else{
   this.pose(t,entry);
   r.setRenderTarget(this.rtScene);r.clear(true,true,true);r.render(this.scene,cam);
   source=this.rtScene.texture;
  }
  if(bloom>0){
   const px=1/this.rtA.width,py=1/this.rtA.height;const spread=Math.max(1,this.pixelH/960);
   this.mBright.uniforms.tSrc.value=source;this.draw(this.mBright,this.rtA);
   for(let k=0;k<2;k++){
    this.mBlur.uniforms.tSrc.value=this.rtA.texture;this.mBlur.uniforms.uStep.value.set(px*spread*(1+k),0);this.draw(this.mBlur,this.rtB);
    this.mBlur.uniforms.tSrc.value=this.rtB.texture;this.mBlur.uniforms.uStep.value.set(0,py*spread*(1+k));this.draw(this.mBlur,this.rtA);
   }
  }
  const u=this.mOut.uniforms;
  u.tSrc.value=source;u.tBloom.value=this.rtA.texture;u.uBloom.value=bloom*1.4;
  u.uStraight.value=this.mode==='export';u.uFlip.value=this.mode==='export';
  this.draw(this.mOut,this.mode==='export'?this.rtOut!:null);
 }

 /** Export: straight-alpha sRGB rows of the last frame, top to bottom, trimmed to the rows that have pixels. */
 readFrame(){
  const w=this.pixelW,h=this.pixelH;
  const data=new Uint8Array(w*h*4);
  this.renderer.readRenderTargetPixels(this.rtOut!,0,0,w,h,data);
  const px=new Uint32Array(data.buffer);
  let top=-1,bottom=-1;
  for(let y=0;y<h&&top<0;y++){const o=y*w;for(let x=0;x<w;x++)if(px[o+x]>>>24){top=y;break}}
  if(top<0)return {top:0,rows:0,data:new Uint8Array(0)};
  for(let y=h-1;y>=top&&bottom<0;y--){const o=y*w;for(let x=0;x<w;x++)if(px[o+x]>>>24){bottom=y;break}}
  return {top,rows:bottom-top+1,data:data.subarray(top*w*4,(bottom+1)*w*4)};
 }

 dispose(){
  for(const e of this.timelines.values())this.dropScenes(e.scenes);
  this.timelines.clear();
  for(const rt of [this.rtScene,this.rtAccum,this.rtA,this.rtB,this.rtOut])rt?.dispose();
  this.env.room.dispose();this.env.chrome.dispose();
  this.renderer.dispose();
  this.renderer.forceContextLoss();
 }
}
