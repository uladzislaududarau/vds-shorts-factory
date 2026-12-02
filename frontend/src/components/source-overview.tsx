import {useState} from 'react';
import {ChartNoAxesColumn,ChartSpline,Film,Grip,Layers3,List} from 'lucide-react';
import {tr} from '../i18n';
import {time,type Source,type Clip} from '../lib';
import {CountUp} from './ui/kit';

type View='dots'|'line'|'bars'|'list';
const BINS=36,DOTS=8;

// Where in the source the found moments sit: one container, the same data, four ways to read it.
export function SourceOverview({sources,clips,onClip}:{sources:Source[];clips:Clip[];onClip:(id:string)=>void}){
 const [selected,setSelected]=useState(''),[view,setView]=useState<View>('dots');
 const source=sources.find(s=>s.id===selected)??sources[0];
 if(!source)return null;
 const moments=clips.filter(c=>c.source_id===source.id).sort((a,b)=>a.start-b.start);
 const bins=Array<number>(BINS).fill(0);
 for(const clip of moments){
  const index=Math.max(0,Math.min(BINS-1,Math.floor(clip.start/Math.max(1,source.duration)*BINS)));
  bins[index]++;
 }
 const peak=Math.max(1,...bins),best=bins.indexOf(Math.max(...bins));
 const views:[View,string,any][]=[['dots',tr("Точки"),Grip],['line',tr("Линия"),ChartSpline],['bars',tr("Столбцы"),ChartNoAxesColumn],['list',tr("Список"),List]];
 const x=(i:number)=>(i+.5)/BINS*100,y=(n:number)=>96-n/peak*88;
 const line=bins.map((n,i)=>`${i?'L':'M'}${x(i).toFixed(2)} ${y(n).toFixed(2)}`).join(' ');
 return <section className="source-overview">
  <div className="overview-picker"><h2><Film size={16}/>{tr("Исходники")} <small>{sources.length}</small></h2>
   <div>{sources.map(s=><button type="button" key={s.id} aria-pressed={s.id===source.id} onClick={()=>setSelected(s.id)}><span>{s.name}</span><small>{time(s.duration)}</small></button>)}</div>
  </div>
  <div className="moment-panel"><header><h2><Layers3 size={16}/>{tr("Найдено моментов")}</h2>
   <div className="chart-switch" style={{'--i':views.findIndex(v=>v[0]===view)} as React.CSSProperties}>
    {views.map(([id,label,Icon])=><button key={id} type="button" aria-label={label} title={label} aria-pressed={view===id} onClick={()=>setView(id)}><Icon size={15}/></button>)}
   </div></header>
   <strong className="moment-total"><CountUp value={moments.length}/></strong><p>{source.name}</p>
   <div className="moment-view" key={source.id+'-'+view}>{moments.length===0?<small>{tr("Найдено моментов")} · 0</small>:view==='list'?
    <ol>{moments.map(c=><li key={c.id}><button onClick={()=>onClip(c.id)}><time>{time(c.start)}–{time(c.end)}</time><span>{c.title}</span></button></li>)}</ol>:
    <><div className="moment-plot" role="img" aria-label={tr("Найдено моментов")+': '+moments.length}>
     {view==='line'?<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path d={line} pathLength={1} vectorEffect="non-scaling-stroke"/></svg>:
      bins.map((n,i)=><div className="col" key={i} title={time(source.duration*i/BINS)+' · '+n}>
       {view==='bars'?<i className={'bar'+(n?'':' off')} style={{height:Math.max(3,n/peak*100)+'%',animationDelay:i*14+'ms'}}/>:
        Array.from({length:n?Math.max(1,Math.round(n/peak*DOTS)):1},(_,j)=><i key={j} className={'dot'+(n?'':' off')} style={{animationDelay:i*14+j*28+'ms'}}/>)}
      </div>)}
     {view==='line'&&<b className="moment-peak" style={{left:x(best)+'%',top:`calc(${y(bins[best])}% - 4px)`}}/>}
    </div><div className="moment-axis">{[0,.25,.5,.75,1].map(f=><time key={f}>{time(source.duration*f)}</time>)}</div></>}</div></div>
 </section>;
}
