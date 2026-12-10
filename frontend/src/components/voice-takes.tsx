import {useEffect,useId,useRef,useState} from 'react';
import {Check,Download,Loader2,Pause,Pencil,Play,Trash2,Undo2,X} from 'lucide-react';
import {tr} from '../i18n';
import {api} from '../lib';
import {Button} from './ui/button';

// Every voiceover of a montage (ElevenLabs and VoxCPM2): listen, rename, download, put back on the timeline.
export type Take={id:string;media_id:string;provider:'elevenlabs'|'voxcpm';label:string;name:string;text:string;created_at:number;duration:number;media_url:string};
const decimal=(n:number)=>n.toFixed(1).replace('.',',');
const excerpt=(text:string)=>{const line=text.replace(/\s+/g,' ').trim();return line.length>48?line.slice(0,47)+'…':line};
const title=(take:Take)=>take.name||excerpt(take.text)||tr("Дубль без текста");
const fileName=(take:Take)=>(title(take).replace(/[\\/:*?"<>|]+/g,'-').slice(0,60)||'voice')+(take.provider==='voxcpm'?'.wav':'.mp3');
const when=(seconds:number)=>{
 const date=new Date(seconds*1000);
 const today=new Date().toDateString()===date.toDateString();
 return today?date.toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'}):date.toLocaleDateString(undefined,{day:'numeric',month:'short'})+' '+date.toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'});
};

export function VoiceTakes({projectId,currentMediaId,refreshKey,busy,onUse}:{
 projectId:string;currentMediaId:string|null;refreshKey:string;busy:boolean;onUse:(takeId:string)=>Promise<void>;
}){
 const [takes,setTakes]=useState<Take[]|null>(null),[error,setError]=useState('');
 const [playing,setPlaying]=useState<string|null>(null),[editing,setEditing]=useState<string|null>(null),[working,setWorking]=useState<string|null>(null);
 const audio=useRef<HTMLAudioElement>(null),list=useRef<HTMLElement>(null),heading=useRef<HTMLElement>(null);
 const id=useId();
 // After renaming, focus returns to that take's «Rename» button.
 const closeEditor=(takeId:string)=>{setEditing(null);requestAnimationFrame(()=>list.current?.querySelector<HTMLElement>(`[data-rename="${takeId}"]`)?.focus())};
 const base=`/montage/projects/${projectId}/voice/takes`;
 const load=()=>api<{takes:Take[]}>(base).then(r=>{setTakes(r.takes);setError('')}).catch(issue=>setError((issue as Error).message));
 useEffect(()=>{void load()},[projectId,refreshKey]);
 useEffect(()=>()=>audio.current?.pause(),[]);

 const play=(take:Take)=>{
  const player=audio.current;
  if(!player)return;
  if(playing===take.id){player.pause();setPlaying(null);return}
  player.src=take.media_url;
  player.currentTime=0;
  player.play().then(()=>setPlaying(take.id)).catch(()=>setPlaying(null));
 };
 const act=async(take:Take,task:()=>Promise<unknown>)=>{
  setWorking(take.id);setError('');
  try{await task()}catch(issue){setError((issue as Error).message)}finally{setWorking(null)}
 };
 if(!takes?.length)return <small className="inline-error voxcpm-message" role="alert">{error}</small>;
 return <section ref={list} className="voxcpm-card voice-takes" aria-labelledby={id}>
  <div className="voxcpm-card-title"><strong id={id} ref={heading} tabIndex={-1}>{tr("Дубли")} <span className="voice-takes-count">{takes.length}</span></strong><small>{tr("Все озвучки этого монтажа. Верните любой дубль на таймлайн.")}</small></div>
  <ul className="voice-takes-list">{takes.map(take=>{
   const current=take.media_id===currentMediaId;
   const disabled=busy||working===take.id;
   return <li key={take.id} className={current?'current':undefined}>
    <Button type="button" size="icon" variant="ghost" className="voice-take-play" aria-label={playing===take.id?tr("Пауза"):tr("Прослушать «{0}»",[title(take)])} onClick={()=>play(take)}>
     {playing===take.id?<Pause size={15} aria-hidden="true"/>:<Play size={15} aria-hidden="true"/>}
    </Button>
    {editing===take.id?<Rename take={take} onCancel={()=>closeEditor(take.id)} onSave={name=>act(take,async()=>{
     const updated=await api<Take>(`${base}/${take.id}`,{method:'PATCH',body:JSON.stringify({name})});
     setTakes(list=>list&&list.map(t=>t.id===take.id?{...t,name:updated.name}:t));closeEditor(take.id);
    })}/>:<div className="voice-take-text" title={take.text}>
     <strong>{title(take)}</strong>
     <small>{take.label} · {tr("{0} с",[decimal(take.duration)])} · {when(take.created_at)}</small>
    </div>}
    {editing!==take.id&&<div className="voice-take-actions">
     {current?<span className="voice-take-badge">{tr("На таймлайне")}</span>
      :<Button type="button" size="sm" disabled={disabled} onClick={()=>act(take,()=>onUse(take.id))}>{working===take.id?<Loader2 size={14} className="spin" aria-hidden="true"/>:<Undo2 size={14} aria-hidden="true"/>}{tr("На таймлайн")}</Button>}
     <Button type="button" size="icon" variant="ghost" disabled={disabled} data-rename={take.id} aria-label={tr("Переименовать «{0}»",[title(take)])} onClick={()=>setEditing(take.id)}><Pencil size={14} aria-hidden="true"/></Button>
     <Button asChild size="icon" variant="ghost"><a href={take.media_url} download={fileName(take)} aria-label={tr("Скачать «{0}»",[title(take)])}><Download size={14} aria-hidden="true"/></a></Button>
     {!current&&<Button type="button" size="icon" variant="ghost" disabled={disabled} aria-label={tr("Убрать «{0}» из списка",[title(take)])} onClick={()=>{if(confirm(tr("Убрать дубль «{0}» из списка? Файл останется в библиотеке монтажа.",[title(take)])))void act(take,async()=>{await api(`${base}/${take.id}`,{method:'DELETE'});if(playing===take.id){audio.current?.pause();setPlaying(null)}setTakes(list=>list&&list.filter(t=>t.id!==take.id));heading.current?.focus()})}}><Trash2 size={14} aria-hidden="true"/></Button>}
    </div>}
   </li>;
  })}</ul>
  <small className="inline-error voxcpm-message" role="alert">{error}</small>
  <audio ref={audio} hidden preload="none" onEnded={()=>setPlaying(null)} onPause={()=>setPlaying(null)}/>
 </section>;
}

function Rename({take,onSave,onCancel}:{take:Take;onSave:(name:string)=>Promise<void>;onCancel:()=>void}){
 const [name,setName]=useState(take.name||title(take));
 const input=useRef<HTMLInputElement>(null);
 useEffect(()=>{input.current?.select()},[]);
 return <form className="voxcpm-rename voice-take-text" onSubmit={e=>{e.preventDefault();void onSave(name.trim())}}>
  <input ref={input} aria-label={tr("Название дубля")} value={name} maxLength={80} onChange={e=>setName(e.target.value)} onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();onCancel()}}}/>
  <Button type="submit" size="icon" variant="ghost" aria-label={tr("Сохранить название")}><Check size={15} aria-hidden="true"/></Button>
  <Button type="button" size="icon" variant="ghost" aria-label={tr("Отменить переименование")} onClick={onCancel}><X size={15} aria-hidden="true"/></Button>
 </form>;
}
