// Live Motion 3D layer over the montage player. The time comes from the player's timeline (never from a
// wall clock) and is snapped to the project's frame grid, so a paused, scrubbed or slowed preview shows
// exactly the frame the export will contain.
import React,{useEffect,useRef,useState} from 'react';
import {MotionEngine} from './engine';
import type {Spec,Timeline} from './types';

export default function MotionOverlay({spec,getTime,onTimeline,onError}:{spec:Spec|null;getTime:()=>number;onTimeline?:(t:Timeline|null)=>void;onError?:(e:string)=>void}){
 const canvas=useRef<HTMLCanvasElement>(null);
 const engine=useRef<MotionEngine|null>(null);
 const state=useRef({ready:false,dirty:true,last:-1,spec:null as Spec|null});
 const timeRef=useRef(getTime);timeRef.current=getTime;
 const [failed,setFailed]=useState(false);
 useEffect(()=>{
  try{engine.current=new MotionEngine('preview',canvas.current!)}
  catch(e:any){setFailed(true);onError?.(String(e?.message||e));return}
  let raf=0;
  // Size is observed, never measured inside the frame loop (no layout reads per frame).
  const size={w:0,h:0};
  const ro=new ResizeObserver(([e])=>{const dpr=Math.min(2,window.devicePixelRatio||1);size.w=e.contentRect.width*dpr;size.h=e.contentRect.height*dpr;state.current.dirty=true});
  ro.observe(canvas.current!);
  const loop=()=>{
   raf=requestAnimationFrame(loop);
   const el=canvas.current,eng=engine.current,st=state.current;
   if(!el||!eng||!st.ready||!st.spec||!size.w)return;
   if(Math.round(size.w)!==el.width||Math.round(size.h)!==el.height){eng.setSize(size.w,size.h);st.dirty=true}
   const fps=st.spec.fps;
   const frame=Math.floor(timeRef.current()*fps+1e-4);
   if(frame===st.last&&!st.dirty)return;
   st.last=frame;st.dirty=false;
   eng.render(frame/fps);
  };
  raf=requestAnimationFrame(loop);
  return()=>{cancelAnimationFrame(raf);ro.disconnect();engine.current?.dispose();engine.current=null};
 },[]);
 useEffect(()=>{
  const st=state.current;
  if(!spec){st.ready=false;onTimeline?.(null);engine.current?.render(0);return}
  let alive=true;
  engine.current?.setSpec(spec).then(tl=>{if(!alive)return;st.spec=spec;st.ready=true;st.dirty=true;onTimeline?.(tl)}).catch(e=>onError?.(String(e?.message||e)));
  return()=>{alive=false};
 },[spec]);
 if(failed)return null;
 return <canvas ref={canvas} className="motion-overlay" aria-hidden="true"/>;
}
