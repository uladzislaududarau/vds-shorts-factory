// Export side of Motion 3D. While a montage render is in the queue, the app window picks up its overlay
// task, draws frame n at t = n / fps with the same engine as the preview and streams the pixels to the
// local server, which encodes them with FFmpeg. Mounted once for the whole app (any page may be open).
import {useEffect,useRef} from 'react';
import {MotionEngine} from './engine';
import {ENGINE,type MotionSettings,type Spec} from './types';

type ServerSpec={engine:string;width:number;height:number;fps:number;format:Spec['format'];duration:number;style:{motion:MotionSettings};words:Spec['words'];faces:Spec['faces']};
const headers={'X-Factory-Client':'local'};
const BATCH_BYTES=24*1024*1024;

async function call(path:string,init:RequestInit={}){
 const r=await fetch('/api/motion'+path,{...init,headers:{...headers,...(init.headers||{})}});
 if(!r.ok){const e=await r.json().catch(()=>({detail:r.statusText}));throw Object.assign(new Error(typeof e.detail==='string'?e.detail:JSON.stringify(e.detail)),{status:r.status})}
 return r.json();
}
export const specFromServer=(s:ServerSpec):Spec=>({width:s.width,height:s.height,fps:s.fps,duration:s.duration,format:s.format,motion:s.style.motion,words:s.words,faces:s.faces});

async function renderTask(id:string,cancelled:()=>boolean){
 const claim=await call(`/tasks/${id}/claim`,{method:'POST'});
 const token:string=claim.token,server:ServerSpec=claim.spec,total:number=claim.total;
 const q=`token=${encodeURIComponent(token)}`;
 let engine:MotionEngine|null=null;
 try{
  if(server.engine!==ENGINE)throw new Error('Окно приложения устарело: перезапустите VDS Shorts Factory');
  const spec=specFromServer(server);
  engine=new MotionEngine('export');
  engine.setSize(spec.width,spec.height);
  const timeline=await engine.setSpec(spec);
  let parts:Uint8Array[]=[],bytes=0,first=0;
  const flush=async(next:number)=>{
   if(!parts.length)return;
   const body=new Uint8Array(bytes);let o=0;for(const p of parts){body.set(p,o);o+=p.length}
   await call(`/tasks/${id}/frames?${q}&start=${first}`,{method:'POST',body,headers:{'Content-Type':'application/octet-stream'}});
   parts=[];bytes=0;first=next;
  };
  for(let n=0;n<total;n++){
   if(cancelled())throw new Error('cancelled');
   engine.render(n/spec.fps);
   const f=engine.readFrame();
   const head=new Uint8Array(8);const dv=new DataView(head.buffer);dv.setUint32(0,f.top,true);dv.setUint32(4,f.rows,true);
   parts.push(head);bytes+=8;
   if(f.rows){const copy=new Uint8Array(f.data);parts.push(copy);bytes+=copy.length}
   if(bytes>=BATCH_BYTES){await flush(n+1);await new Promise(r=>setTimeout(r,0))}
  }
  await flush(total);
  await call(`/tasks/${id}/finish?${q}`,{method:'POST',body:JSON.stringify({frames:total,events:timeline.sfx}),headers:{'Content-Type':'application/json'}});
 }catch(e:any){
  if(e?.message!=='cancelled'&&e?.status!==409&&e?.status!==404)await call(`/tasks/${id}/fail?${q}`,{method:'POST',body:JSON.stringify({error:String(e?.message||e).slice(0,380)}),headers:{'Content-Type':'application/json'}}).catch(()=>{});
  throw e;
 }finally{engine?.dispose()}
}

/** Polls for overlay tasks while a montage render is queued or running (mounted only then). */
export function MotionRenderService(){
 const busy=useRef(false);
 useEffect(()=>{
  let stop=false;
  const tick=async()=>{
   if(busy.current||stop)return;
   try{
    const tasks:{id:string;engine:string}[]=await call('/tasks');
    const task=tasks.find(t=>t.engine===ENGINE)||tasks[0];
    if(!task)return;
    busy.current=true;
    await renderTask(task.id,()=>stop);
   }catch{/* another window owns it, or the job was cancelled: the server reports the state */}
   finally{busy.current=false}
  };
  const id=setInterval(tick,1500);tick();
  return()=>{stop=true;clearInterval(id)};
 },[]);
 return null;
}
export default MotionRenderService;
