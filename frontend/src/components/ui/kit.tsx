import * as React from 'react';

const reduced=()=>typeof matchMedia!=='undefined'&&matchMedia('(prefers-reduced-motion: reduce)').matches;
const easeOut=(x:number)=>x>=1?1:1-Math.pow(2,-10*x);

// Used disk space as a segmented gauge (red when less than 5 GB is free).
export function DiskSegments({free,total,count=24}:{free?:number;total?:number;count?:number}){
 const used=free!=null&&total?Math.min(1,Math.max(0,1-free/total)):0;
 const on=Math.round(used*count);
 return <div className={'disk-segs'+(free!=null&&free<5*1024**3?' low':'')} aria-hidden="true">
  {Array.from({length:count},(_,i)=><i key={i} className={i<on?'on':undefined}/>)}
 </div>;
}

// A number that glides from its previous real value to the new one (tabular digits keep the width steady).
export function CountUp({value,duration=900}:{value:number;duration?:number}){
 const [shown,setShown]=React.useState(()=>reduced()?value:0);
 const from=React.useRef(shown);
 React.useEffect(()=>{
  if(reduced()){setShown(value);return}
  const start=from.current,t0=performance.now();let frame=0;
  const tick=(t:number)=>{const x=Math.min(1,(t-t0)/duration),v=Math.round(start+(value-start)*easeOut(x));from.current=v;setShown(v);if(x<1)frame=requestAnimationFrame(tick)};
  frame=requestAnimationFrame(tick);
  return()=>cancelAnimationFrame(frame);
 },[value,duration]);
 return <span className="count-up">{shown}</span>;
}

// Page entrance: top-level blocks rise in with a short stagger. The first screen of the session gets the full
// sequence; later page switches use a quicker one so navigation never waits on animation.
let firstReveal=true;
export function revealChildren(container:HTMLElement|null){
 if(!container||reduced())return;
 const blocks=Array.from(container.children).filter((el):el is HTMLElement=>el instanceof HTMLElement).slice(0,8);
 const full=firstReveal;firstReveal=false;
 blocks.forEach((el,i)=>el.animate(
  [{opacity:0,transform:`translateY(${full?12:6}px)`},{opacity:1,transform:'none'}],
  {duration:full?620:340,delay:i*(full?55:28),easing:'cubic-bezier(.16,1,.3,1)',fill:'backwards'}));
}

// Range inputs draw their filled part from --fill (0–100%). Covers user drags (input events) and value changes
// made by React (value attribute updates, new sliders mounting).
export function installRangeFill(){
 const update=(el:HTMLInputElement)=>{
  const min=el.min===''?0:+el.min,max=el.max===''?100:+el.max,value=+el.value;
  el.style.setProperty('--fill',(max>min?Math.min(100,Math.max(0,(value-min)/(max-min)*100)):0)+'%');
 };
 let queued=0;
 const all=()=>{queued=0;document.querySelectorAll<HTMLInputElement>('input[type=range]').forEach(update)};
 const schedule=()=>{if(!queued)queued=requestAnimationFrame(all)};
 document.addEventListener('input',e=>{const t=e.target;if(t instanceof HTMLInputElement&&t.type==='range')update(t)},true);
 new MutationObserver(schedule).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['value','min','max']});
 schedule();
}
