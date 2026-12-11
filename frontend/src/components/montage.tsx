import {tr} from '../i18n';
import {Select} from './ui/select';
import React,{useCallback,useEffect,useId,useMemo,useRef,useState} from 'react';
import {ArrowLeft,ArrowDown,ArrowUp,AudioLines,Check,CheckCircle2,Clapperboard,Download,Film,FolderOpen,Library,Loader2,Music,Pause,Play,Plus,Scissors,Subtitles,Trash2,Upload,Volume2,VolumeX,X,Monitor,Smartphone,AlertCircle,Sparkles,Mic,Square,RectangleVertical,Gauge} from 'lucide-react';
import {Button} from './ui/button';
import {CloseButton} from './ui/close-button';
import {VoxCPMVoice,type VoiceReference,type VoxCPMSource} from './voxcpm-voice';
import {VoiceTakes} from './voice-takes';
// Local takes are labelled «VoxCPM2» or «VoxCPM2 · <saved voice>».
const isLocalVoice=(label?:string|null)=>!!label?.startsWith('VoxCPM2');
import {api,post,time,voiceList,REVEAL_LABEL,type Clip,type Job,type Source,type Voice} from '../lib';
import {VIDEO_SIZES,type VideoAspect} from '../video-formats';
import {DEFAULT_MOTION,type MotionSettings,type Spec as MotionSpec,type Timeline as MotionTimeline,type FaceSample} from '../motion/types';
// three.js loads only when Motion 3D is used.
const MotionOverlay=React.lazy(()=>import('../motion/overlay'));
const MotionPanel=React.lazy(()=>import('../motion/panel').then(m=>({default:m.MotionPanel})));

type ClipItem={id:string;media_kind:'upload'|'source'|'render';media_id:string;start:number;end:number;volume:number;muted:boolean;captions:boolean};
type AudioItem={id:string;kind:'file'|'music'|'voice';label?:string;media_id:string;at:number;offset:number;duration:number;volume:number;fade_in:number;fade_out:number;lane?:number};
type Style={enabled:boolean;template:string;color:string;accent:string;size:number;uppercase:boolean;words:number;outline:number;position:number;mode?:'classic'|'motion';motion?:MotionSettings};
type Word={word:string;start:number;end:number;clip?:number};
type Plan={format:VideoAspect;fit:'blur'|'fill'|'fit';fps:30|60;quality:number;normalize:boolean;duck?:boolean;clips:ClipItem[];audio:AudioItem[];audio_lanes?:number;subtitles:Style;language:string;caption_edits:Record<string,Word[]>;caption_source?:'clips'|'voice';voice_edits?:Record<string,Word[]>};
type MediaInfo={title:string;duration:number;has_audio?:boolean;media_url:string|null;thumbnail_url?:string|null;error?:string};
type Project={id:string;title:string;revision:number;duration:number;clip_count:number;format:VideoAspect;video_url:string|null;stale:boolean;thumbnail_url:string|null;updated_at:number;plan?:Plan;media?:Record<string,MediaInfo>;words?:Record<string,Word[]|null>;jobs?:Record<string,{id:string;stage:string;progress:number;status:string}|null>;last_render?:{id:string;status:string;error:string|null;qc:any}|null;music_variants?:Variant[];voice_words?:Record<string,Word[]|null>;last_voice?:{text:string}|null};
type Variant={id:string;label:string;duration:number;media_url:string;created_at:number;job_id:string};
type Template={id:string;label:string;hint:string;defaults:Partial<Style>};

const uid=()=>'i'+Date.now().toString(36)+Math.random().toString(36).slice(2,8);
const seconds=(n:number)=>tr("{0} с",[n.toFixed(1).replace('.',',')]);
const clamp=(v:number,lo:number,hi:number)=>Math.min(hi,Math.max(lo,v));
// Same ducking as the server render: music keeps 35% under a voiceover, with 0.3 s ramps.
const DUCK_LEVEL=.35,DUCK_RAMP=.3;
const duckFactor=(plan:Plan,item:AudioItem,t:number)=>{
 if(item.kind==='voice'||plan.duck===false)return 1;
 let inside=0;
 for(const v of plan.audio)if(v.kind==='voice'&&v.volume>0)inside=Math.max(inside,clamp((t-(v.at-DUCK_RAMP))/DUCK_RAMP,0,1)*clamp((v.at+v.duration+DUCK_RAMP-t)/DUCK_RAMP,0,1));
 return 1-(1-DUCK_LEVEL)*inside;
};
// Voiceover words placed on the montage timeline — same rules as voice_timeline_words() on the server.
// They follow the voice track over every clip; the per-clip caption switch is only for the clips' own speech.
const voiceTimeline=(plan:Plan,starts:number[],total:number,original:Record<string,Word[]|null>|undefined):Word[]|null=>{
 const voices=plan.audio.filter(a=>a.kind==='voice');
 if(plan.caption_source!=='voice'||!voices.length)return null;
 const out:Word[]=[];
 for(const v of voices){
  const words=plan.voice_edits?.[v.media_id]??original?.[v.media_id];
  for(const w of words||[]){
   if(w.start<v.offset-.025||w.start>=v.offset+v.duration)continue;
   const start=v.at+w.start-v.offset,end=Math.min(v.at+Math.min(w.end,v.offset+v.duration)-v.offset,total);
   if(start>=total||end<=start)continue;
   out.push({word:w.word,start,end});
  }
 }
 return out.sort((a,b)=>a.start-b.start);
};
// Motion 3D words on the output timeline — the same rules and rounding as timeline_words()/motion_spec() on the server.
const r3=(n:number)=>Math.round(n*1000)/1000;
const motionTimelineWords=(plan:Plan,wordsFor:(c:ClipItem)=>Word[]|null,voice:Word[]|null):Word[]=>{
 if(voice)return voice.map(w=>({word:w.word,start:r3(w.start),end:r3(w.end),clip:-1}));
 const out:Word[]=[];let offset=0;
 plan.clips.forEach((c,index)=>{
  const len=c.end-c.start;
  if(c.captions)for(const w of wordsFor(c)||[]){const start=Math.max(offset,w.start-c.start+offset),end=Math.min(offset+len,w.end-c.start+offset);if(end>start)out.push({word:w.word,start:r3(start),end:r3(end),clip:index})}
  offset+=len;
 });
 return out;
};
type SfxMeta=Record<string,{anchor:number;duration:number;url:string}>;
let sfxMetaJob:Promise<SfxMeta>|null=null;
const sfxMeta=()=>sfxMetaJob||(sfxMetaJob=api('/motion/sfx').then(r=>r.kinds).catch(e=>{sfxMetaJob=null;throw e}));
// Caption phrases exactly as they appear on screen: up to `per` words, broken at pauses and sentence ends.
const groupWords=(words:Word[],per:number):Word[][]=>{
 const groups:Word[][]=[];let cur:Word[]=[];
 for(const w of words){if(cur.length&&(cur.length>=per||w.start-cur[cur.length-1].end>.6)){groups.push(cur);cur=[]}cur.push(w);if(/[.!?…]$/.test(w.word)){groups.push(cur);cur=[]}}
 if(cur.length)groups.push(cur);
 return groups;
};
const clock=(t:number)=>{const v=Math.max(0,t),m=Math.floor(v/60);return `${m}:${(v-m*60).toFixed(1).padStart(4,'0')}`};
// A phrase edited as text: same word count keeps every timestamp; otherwise the phrase time is shared by word length.
const retime=(group:Word[],text:string):Word[]=>{
 const tokens=text.split(/\s+/).filter(Boolean);
 if(tokens.length===group.length)return group.map((w,i)=>({word:tokens[i],start:w.start,end:w.end}));
 const from=group[0].start,to=group[group.length-1].end,weights=tokens.map(t=>t.length+1),sum=weights.reduce((a,b)=>a+b,0);
 let at=from;
 return tokens.map((word,i)=>{const start=at;at=i===tokens.length-1?to:at+(to-from)*weights[i]/sum;return {word,start:+start.toFixed(3),end:+at.toFixed(3)}});
};
function PhraseRow({group,base,active,hint,onSeek,onCommit}:{hint:string;group:Word[];base:number;active:boolean;onSeek:(t:number)=>void;onCommit:(text:string)=>void}){
 const text=group.map(w=>w.word).join(' ');
 const [draft,setDraft]=useState(text);
 useEffect(()=>setDraft(text),[text]);
 const start=base+group[0].start,end=base+group[group.length-1].end;
 const commit=()=>{if(draft.trim()===text)return;onCommit(draft);setDraft(text)}; // the new text arrives via props (words may regroup)
 return <div className={'phrase-row'+(active?' active':'')}>
  <button type="button" className="phrase-time" title={tr("Перейти к фразе · {0}–{1}",[clock(start),clock(end)])} onClick={()=>onSeek(start+.01)}><Play size={10}/>{clock(start)}</button>
  <input aria-label={tr("Фраза с {0}",[clock(start)])} aria-describedby={hint} maxLength={400} value={draft} onChange={e=>setDraft(e.target.value)} onBlur={commit}
   onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();commit();(e.target as HTMLInputElement).blur()}else if(e.key==='Escape'){setDraft(text);requestAnimationFrame(()=>(e.target as HTMLInputElement).blur())}}}/>
 </div>;
}
// Caption text editor: one row per on-screen phrase, its start time on the left (click to jump there).
function PhraseEditor({words,inside,base,per,playhead,onSeek,onChange}:{words:Word[];inside:Word[];base:number;per:number;playhead:number;onSeek:(t:number)=>void;onChange:(w:Word[])=>void}){
 const groups=useMemo(()=>groupWords(inside,per),[inside,per]);
 const list=useRef<HTMLDivElement>(null),hint=React.useId();
 const active=groups.findIndex(g=>playhead>=base+g[0].start&&playhead<=base+g[g.length-1].end);
 useEffect(()=>{const box=list.current;if(!box||active<0||box.contains(document.activeElement))return;const row=box.children[active] as HTMLElement|undefined;if(!row)return;
  if(row.offsetTop<box.scrollTop||row.offsetTop+row.offsetHeight>box.scrollTop+box.clientHeight)box.scrollTop=row.offsetTop-box.clientHeight/3},[active]);
 const commit=(g:Word[],text:string)=>{const i=words.indexOf(g[0]);if(i<0)return;onChange([...words.slice(0,i),...retime(g,text),...words.slice(i+g.length)].map(w=>({word:w.word,start:w.start,end:w.end})))};
 return <><div className="phrase-list" ref={list}>{groups.map((g,i)=><PhraseRow key={i+':'+g[0].start} group={g} base={base} active={i===active} hint={hint} onSeek={onSeek} onCommit={t=>commit(g,t)}/>)}</div>
  <small id={hint} className="phrase-hint">{tr("Исправьте слова прямо в строке — Enter сохраняет, Esc отменяет. Время слева — начало фразы в видео, нажмите, чтобы прослушать.")}</small></>;
}
// Audio layers: tracks on different layers play together (the render mixes all of them).
const MAX_LANES=8;
const MAX_AUDIO_TIME=3*3600;
const MIN_AUDIO_TRIM=.2;
const roundTime=(value:number)=>Math.round(value*100)/100;
const laneOf=(a:AudioItem)=>a.lane??0;
const laneCount=(plan:Plan)=>Math.min(MAX_LANES,Math.max(plan.audio_lanes||1,...plan.audio.map(a=>laneOf(a)+1)));
const overlaps=(a:AudioItem,start:number,end:number)=>a.at<end&&start<a.at+a.duration;
const freeLane=(items:AudioItem[],start:number,end:number,from=0)=>{
 for(let l=from;l<MAX_LANES;l++)if(!items.some(a=>laneOf(a)===l&&overlaps(a,start,end)))return l;
 for(let l=0;l<from;l++)if(!items.some(a=>laneOf(a)===l&&overlaps(a,start,end)))return l;
 return Math.min(from,MAX_LANES-1);
};
// Older montages kept every sound on one row: spread overlapping tracks over separate layers.
const packLanes=(plan:Plan):Plan=>{
 const placed:AudioItem[]=[];
 for(const a of plan.audio){const busy=placed.some(b=>laneOf(b)===laneOf(a)&&overlaps(b,a.at,a.at+a.duration));placed.push(busy?{...a,lane:freeLane(placed,a.at,a.at+a.duration,laneOf(a))}:{...a,lane:laneOf(a)})}
 const lanes=Math.max(plan.audio_lanes||1,...placed.map(a=>laneOf(a)+1));
 return {...plan,audio:placed,audio_lanes:Math.min(MAX_LANES,lanes)};
};
const trackLabel=(a:AudioItem,title?:string)=>a.kind==='music'?tr("AI-музыка · {0}",[a.label||'']):a.kind==='voice'?tr("AI-озвучка · {0}",[a.label||'']):title||tr("Аудио");
const STORE='montage-project';
const RIGHTS='montage-rights-confirmed';
const read=(key:string)=>{try{return localStorage.getItem(key)}catch{return null}};
const write=(key:string,value:string|null)=>{try{value===null?localStorage.removeItem(key):localStorage.setItem(key,value)}catch{}};
const FONT:Record<string,{family:string;weight:number}>={bold:{family:'"Arial Black", Arial, sans-serif',weight:900},box:{family:'"Avenir Next", Avenir, "Segoe UI", sans-serif',weight:700},single:{family:'Impact, "Arial Black", sans-serif',weight:400},clean:{family:'"Helvetica Neue", "Segoe UI", Helvetica, Arial, sans-serif',weight:500},neon:{family:'"Helvetica Neue", "Segoe UI", Helvetica, Arial, sans-serif',weight:900}};
const ACCENT_LABEL=():Record<string,string>=>({bold:tr("Цвет активного слова"),box:tr("Цвет плашки"),single:tr("Второй цвет"),clean:tr("Цвет акцента"),neon:tr("Цвет свечения")});
const FORMAT_LABEL=():Record<VideoAspect,string>=>({'9:16':tr("Вертикальное 9:16"),'16:9':'Full HD 16:9','1:1':tr("Квадратное 1:1"),'4:5':'LinkedIn 4:5'});

function Field({label,children,hint}:{label:string;children:React.ReactNode;hint?:string}){return <label className="field"><span>{label}</span>{children}{hint&&<small>{hint}</small>}</label>}
function Toggle({label,checked,onChange,description}:{label:string;checked:boolean;onChange:(v:boolean)=>void;description?:string}){return <label className="toggle-row"><div><span>{label}</span>{description&&<small>{description}</small>}</div><input type="checkbox" role="switch" checked={checked} onChange={e=>onChange(e.target.checked)}/></label>}

export function MontagePage({clips,sources,jobs,toast,onQueue}:{clips:Clip[];sources:Source[];jobs:Job[];toast:(t:string,e?:boolean)=>void;onQueue:()=>void}){
 const [projectId,setProjectId]=useState<string|null>(()=>read(STORE));
 const open=(id:string|null)=>{setProjectId(id);write(STORE,id)};
 if(projectId)return <MontageEditor key={projectId} projectId={projectId} onClose={()=>open(null)} clips={clips} sources={sources} jobs={jobs} toast={toast} onQueue={onQueue}/>;
 return <ProjectList onOpen={open} toast={toast}/>;
}

function ProjectList({onOpen,toast}:{onOpen:(id:string)=>void;toast:(t:string,e?:boolean)=>void}){
 const [projects,setProjects]=useState<Project[]|null>(null);
 const load=()=>api('/montage/projects').then(setProjects).catch(e=>toast(e.message,true));
 useEffect(()=>{load()},[]);
 const create=async()=>{try{const p=await post('/montage/projects',{title:tr("Монтаж {0}",[new Date().toLocaleDateString('ru-RU')])});onOpen(p.id)}catch(e:any){toast(e.message,true)}};
 const remove=async(p:Project)=>{if(!confirm(tr("Удалить монтаж «{0}»? Готовые MP4 останутся на диске.",[p.title])))return;try{await api('/montage/projects/'+p.id,{method:'DELETE'});load()}catch(e:any){toast(e.message,true)}};
 return <>
  <div className="page-title"><div><h1>{tr("Монтаж")}</h1><p>{tr("Склейте несколько коротких роликов в одно видео: обрезка, музыка, субтитры.")}</p></div><Button variant="default" onClick={create}><Plus size={16}/>{tr("Новый монтаж")}</Button></div>
  {!projects?<div className="skeleton block"/>:projects.length?<div className="montage-projects">{projects.map(p=><article className="montage-project" key={p.id}>
   <button className="montage-project-cover" onClick={()=>onOpen(p.id)} aria-label={tr("Открыть {0}",[p.title])}>{p.thumbnail_url?<img src={p.thumbnail_url} alt=""/>:<Film size={34} strokeWidth={1}/>}<span className="cover-time">{time(p.duration)}</span></button>
   <div className="montage-project-body"><button className="card-title" onClick={()=>onOpen(p.id)}>{p.title}</button><small>{p.clip_count} {tr("клипов ·")} {FORMAT_LABEL()[p.format]}</small>
    <div className="spread"><span className={'badge '+(p.video_url&&!p.stale?'positive':'')}>{p.video_url?(p.stale?tr("Есть изменения"):tr("Видео готово")):tr("Черновик")}</span><Button size="icon" variant="ghost" aria-label={tr("Удалить монтаж")} onClick={()=>remove(p)}><Trash2 size={15}/></Button></div></div>
  </article>)}</div>:<div className="empty montage-empty"><Clapperboard size={30} strokeWidth={1}/><h3>{tr("Соберите первое видео из нескольких клипов")}</h3>
   <ol className="montage-steps"><li><b>1</b>{tr("Добавьте 3–10 клипов с компьютера или из библиотеки")}</li><li><b>2</b>{tr("Обрежьте лишнее и расставьте по порядку")}</li><li><b>3</b>{tr("Добавьте музыку и субтитры — и создайте MP4")}</li></ol>
   <Button variant="default" onClick={create}><Plus size={16}/>{tr("Новый монтаж")}</Button></div>}
 </>;
}

function MontageEditor({projectId,onClose,clips,sources,jobs,toast,onQueue}:{projectId:string;onClose:()=>void;clips:Clip[];sources:Source[];jobs:Job[];toast:(t:string,e?:boolean)=>void;onQueue:()=>void}){
 const [project,setProject]=useState<Project|null>(null),[plan,setPlan]=useState<Plan|null>(null),[title,setTitle]=useState(''),[media,setMedia]=useState<Record<string,MediaInfo>>({});
 const [saveState,setSaveState]=useState<'saved'|'dirty'|'saving'|'error'>('saved'),[saveError,setSaveError]=useState('');
 const [tab,setTab]=useState('clips'),[selected,setSelected]=useState<string|null>(null),[selectedAudio,setSelectedAudio]=useState<string|null>(null);
 const [audioTab,setAudioTab]=useState<AudioItem['kind']>('music');
 const [templates,setTemplates]=useState<Template[]>([]),[pickerOpen,setPickerOpen]=useState(false),[showResult,setShowResult]=useState(false),[busy,setBusy]=useState(false);
 const [playhead,setPlayhead]=useState(0),[renderOpen,setRenderOpen]=useState(false);
 const [faces,setFaces]=useState<{key:string;faces:FaceSample[]}>({key:'',faces:[]});
 const player=useRef<PlayerHandle>(null);
 const voiceDraft=useRef<string|null>(null);
 const voiceInFlight=useRef(false);
 // The provider choice is remembered in the browser; the voice sample is not (it stays in this editor session).
 const [voiceProvider,setVoiceProviderState]=useState<VoiceProvider>(()=>{try{return localStorage.getItem(PROVIDER_KEY)==='voxcpm'?'voxcpm':'elevenlabs'}catch{return 'elevenlabs'}});
 const setVoiceProvider=(value:VoiceProvider)=>{setVoiceProviderState(value);try{localStorage.setItem(PROVIDER_KEY,value)}catch{}};
 const [voiceReference,setVoiceReference]=useState<VoiceReference|null>(null);
 const [voiceRequest,setVoiceRequest]=useState<VoiceProvider|null>(null),[voiceError,setVoiceError]=useState('');
 const version=useRef(0);

 const apply=(p:Project,replacePlan:boolean)=>{setProject(p);setMedia(m=>({...m,...(p.media||{})}));if(replacePlan&&p.plan){setPlan(packLanes(p.plan));setTitle(p.title)}};
 // The AI music job writes its track into the server plan; everything else is owned by the editor.
 const withServerMusic=(local:Plan,server?:Plan)=>({...local,audio:[...local.audio.filter(a=>a.kind!=='music'),...(server?.audio||[]).filter(a=>a.kind==='music')]});
 const load=useCallback(async(mode:'replace'|'keep'|'merge'='keep')=>{try{const p:Project=await api('/montage/projects/'+projectId);apply(p,mode==='replace');if(mode==='merge'&&p.plan)setPlan(local=>local&&withServerMusic(local,p.plan))}catch(e:any){toast(e.message,true);if(String(e.original??e.message).includes('не найден'))onClose()}},[projectId]);
 useEffect(()=>{load('replace');api('/montage/templates').then(setTemplates).catch(()=>{})},[projectId]);

 const put=(current:Plan,revision:number)=>api('/montage/projects/'+projectId,{method:'PUT',body:JSON.stringify({title:title.trim()||tr("Без названия"),plan:current,revision})});
 const saveResolving=async(current:Plan):Promise<{p:Project;plan:Plan;merged:boolean}>=>{
  try{return {p:await put(current,project!.revision),plan:current,merged:false}}
  catch(e:any){
   if(e.message!=='revision-conflict')throw e;
   const server:Project=await api('/montage/projects/'+projectId);
   const merged=withServerMusic(current,server.plan);
   return {p:await put(merged,server.revision),plan:merged,merged:true};
  }
 };
 // Autosave: the local plan is the source of truth; the server answer only refreshes media/words/status.
 useEffect(()=>{
  if(!plan||!project||saveState!=='dirty')return;
  const mine=++version.current;
  const id=setTimeout(async()=>{
   setSaveState('saving');
   try{const r=await saveResolving(plan);if(mine===version.current){apply(r.p,false);if(r.merged)setPlan(r.plan);setSaveState('saved');setSaveError('')}}
   catch(e:any){if(mine===version.current){setSaveState('error');setSaveError(e.message)}}
  },700);
  return()=>clearTimeout(id);
 },[plan,title,saveState]);
 const update=(fn:(p:Plan)=>Plan)=>{setPlan(p=>p&&fn(p));setSaveState('dirty')};
 const flush=async()=>{if(saveState==='saved'||!plan)return true;try{version.current++;const r=await saveResolving(plan);apply(r.p,false);if(r.merged)setPlan(r.plan);setSaveState('saved');return true}catch(e:any){setSaveState('error');setSaveError(e.message);toast(e.message,true);return false}};

 // Background jobs (render / speech / music) are tracked through the global queue poll.
 const trackedJob=(kind:string)=>{const id=project?.jobs?.[kind]?.id;return id?jobs.find(j=>j.id===id):undefined};
 const renderJob=trackedJob('montage'),wordsJob=trackedJob('montage_words'),musicJob=trackedJob('montage_music');
 const watched=useRef<Record<string,string>>({});
 // project.jobs lists only jobs that were active at the last load, so a finished one is reported exactly once.
 useEffect(()=>{for(const job of [renderJob,wordsJob,musicJob]){
  if(!job||!['Completed','Failed','Cancelled'].includes(job.status)||watched.current[job.id]===job.status)continue;
  watched.current[job.id]=job.status;
  load(job.kind==='montage_music'?'merge':'keep');
  if(job.status==='Completed'&&job.kind==='montage'){toast(tr("Видео готово"));setShowResult(true);setRenderOpen(true)}
  if(job.status==='Completed'&&job.kind==='montage_music'){toast(tr("Музыка готова и добавлена на всю длину монтажа"));setShowResult(false)}
  if(job.status==='Failed')toast(job.error||tr("Задача завершилась с ошибкой"),true);
 }},[jobs]);
 const isActive=(job?:Job)=>!!job&&['Queued','Running','Paused'].includes(job.status);
 const activeRender=isActive(renderJob),activeWords=isActive(wordsJob);

 // Faces for Motion 3D composition: found on this computer (OpenCV), cached per clip on the server.
 const faceKey=plan&&plan.subtitles.enabled&&plan.subtitles.mode==='motion'&&plan.subtitles.motion?.avoid_faces!==false?JSON.stringify({format:plan.format,fit:plan.fit,clips:plan.clips.map(c=>({media_kind:c.media_kind,media_id:c.media_id,start:c.start,end:c.end}))}):'';
 useEffect(()=>{
  if(!faceKey){setFaces({key:'',faces:[]});return}
  let alive=true;
  const id=setTimeout(()=>{api('/motion/faces',{method:'POST',body:faceKey}).then(r=>{if(alive)setFaces({key:faceKey,faces:r.faces})}).catch(()=>{})},500);
  return()=>{alive=false;clearTimeout(id)};
 },[faceKey]);
 const motionCache=useRef<{key:string;spec:MotionSpec|null}>({key:'',spec:null});
 // Backspace or Delete removes the selected clip or sound (the one whose tab is open), unless the user is typing.
 const removeSelected=useRef<()=>boolean>(()=>false);
 useEffect(()=>{
  const key=(e:KeyboardEvent)=>{
   if((e.key!=='Backspace'&&e.key!=='Delete')||e.metaKey||e.ctrlKey||e.altKey||e.defaultPrevented)return;
   const target=e.target as HTMLElement|null;
   if(target?.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="dialog"]')||document.querySelector('dialog[open]'))return;
   if(removeSelected.current())e.preventDefault();
  };
  document.addEventListener('keydown',key);
  return()=>document.removeEventListener('keydown',key);
 },[]);
 if(!plan||!project)return <><div className="page-title"><h1>{tr("Монтаж")}</h1></div><div className="skeleton block"/></>;
 const total=plan.clips.reduce((n,c)=>n+c.end-c.start,0);
 const currentVoice=plan.audio.find(a=>a.kind==='voice');
 const starts:number[]=[];plan.clips.reduce((n,c)=>{starts.push(n);return n+c.end-c.start},0);
 const selectedClip=plan.clips.find(c=>c.id===selected)||null;

 const addClips=(items:{kind:ClipItem['media_kind'];id:string;start:number;end:number;info:MediaInfo;captions:boolean}[])=>{
  const created=items.map(i=>({id:uid(),media_kind:i.kind,media_id:i.id,start:i.start,end:i.end,volume:1,muted:false,captions:i.captions} as ClipItem));
  setMedia(m=>({...m,...Object.fromEntries(created.map((c,n)=>[c.id,items[n].info]))}));
  update(p=>({...p,clips:[...p.clips,...created]}));
  if(created.length)setSelected(created[created.length-1].id);
 };
 const changeClip=(id:string,patch:Partial<ClipItem>)=>update(p=>({...p,clips:p.clips.map(c=>c.id===id?{...c,...patch}:c)}));
 const moveClip=(id:string,delta:number)=>update(p=>{const list=[...p.clips];const i=list.findIndex(c=>c.id===id);const j=i+delta;if(i<0||j<0||j>=list.length)return p;[list[i],list[j]]=[list[j],list[i]];return {...p,clips:list}});
 const reorder=(from:number,to:number)=>update(p=>{const list=[...p.clips];const [item]=list.splice(from,1);list.splice(to,0,item);return {...p,clips:list}});
 const removeClip=(id:string)=>update(p=>{const edits={...p.caption_edits};delete edits[id];return {...p,clips:p.clips.filter(c=>c.id!==id),caption_edits:edits}});
 const changeAudio=(id:string,patch:Partial<AudioItem>)=>update(p=>({...p,audio:p.audio.map(a=>a.id===id?{...a,...patch}:a)}));
 removeSelected.current=()=>{
  if(tab==='clips'&&selectedClip){removeClip(selectedClip.id);setSelected(null);return true}
  if(tab==='audio'&&selectedAudio&&plan.audio.some(a=>a.id===selectedAudio)){update(p=>({...p,audio:p.audio.filter(a=>a.id!==selectedAudio)}));setSelectedAudio(null);return true}
  return false;
 };
 // Drag on the timeline: a busy target layer sends the track to the nearest free one (a new layer if needed).
 const moveAudio=(id:string,at:number,lane:number)=>update(p=>{
  const item=p.audio.find(a=>a.id===id);if(!item)return p;
  const others=p.audio.filter(a=>a.id!==id);
  const target=freeLane(others,at,at+item.duration,lane);
  return {...p,audio:p.audio.map(a=>a.id===id?{...a,at,lane:target}:a),audio_lanes:Math.min(MAX_LANES,Math.max(laneCount(p),target+1))};
 });
 const addLane=()=>update(p=>({...p,audio_lanes:Math.min(MAX_LANES,laneCount(p)+1)}));
 const removeLane=(lane:number)=>update(p=>p.audio.some(a=>laneOf(a)===lane)?p:({...p,audio:p.audio.map(a=>laneOf(a)>lane?{...a,lane:laneOf(a)-1}:a),audio_lanes:Math.max(1,laneCount(p)-1)}));
 const trimClip=(id:string,patch:{start?:number;end?:number})=>{
  const i=plan.clips.findIndex(c=>c.id===id);if(i<0)return;
  changeClip(id,patch);
  // Show the exact frame at the cut while dragging.
  const c={...plan.clips[i],...patch};
  player.current?.showFrame(i,patch.start!==undefined?c.start:Math.max(c.start,c.end-.04));
 };
 const style=(patch:Partial<Style>)=>{setShowResult(false);update(p=>({...p,subtitles:{...p.subtitles,...patch}}))};

 const createVideo=async()=>{
  if(!plan.clips.length){toast(tr("Добавьте хотя бы один клип"),true);return}
  setBusy(true);
  try{if(!(await flush()))return;await post(`/montage/projects/${projectId}/render`);await load('keep');toast(tr("Видео поставлено в очередь. Можно продолжать работу."))}
  catch(e:any){toast(e.message,true)}finally{setBusy(false)}
 };
 const recognize=async()=>{
  setBusy(true);
  try{if(!(await flush()))return;const r=await post(`/montage/projects/${projectId}/recognize`);await load('keep');toast(r.ready?tr("Текст уже распознан"):tr("Распознаю речь на этом компьютере…"))}
  catch(e:any){toast(e.message,true)}finally{setBusy(false)}
 };
 const generateMusic=async(body:{style:string;tempo:string;notes:string;consent:true})=>{
  setBusy(true);
  try{if(!(await flush()))return false;await post(`/montage/projects/${projectId}/music`,body);await load('keep');toast(tr("ElevenLabs сочиняет музыку. Можно продолжать монтаж."));return true}
  catch(e:any){toast(e.message,true);return false}finally{setBusy(false)}
 };
 const placeVoice=(result:VoiceResult,text:string,message?:string)=>{
  const {media:take,label,words}=result;
  const id=uid();
  setMedia(x=>({...x,[id]:{title:take.title,duration:take.duration,media_url:take.media_url}}));
  setProject(x=>x&&({...x,last_voice:{text},voice_words:{...(x.voice_words||{}),[take.id]:words??null}}));
  update(p=>{
   const current=p.audio.find(a=>a.kind==='voice');
   const audio=p.audio.filter(a=>a.kind!=='voice');
   const at=current?.at??0;
   const lane=current?laneOf(current):freeLane(audio,at,at+take.duration);
   const item:AudioItem={id,kind:'voice',label,media_id:take.id,at,offset:0,duration:take.duration,volume:current?.volume??1,fade_in:0,fade_out:0,lane};
   // Keep the previous take's position, lane and volume even if they changed during synthesis.
   if(current)audio.splice(p.audio.indexOf(current),0,item);else audio.push(item);
   const silent=p.clips.every(c=>c.muted||c.volume===0||media[c.id]?.has_audio===false);
   const useVoice=!current&&(silent||captionWords.length===0);
   return {...p,audio,audio_lanes:Math.max(laneCount(p),lane+1),...(useVoice?{caption_source:'voice' as const}:{})};
  });
  setSelectedAudio(id);
  toast(message||tr("Озвучка готова и добавлена целиком · {0}",[seconds(take.duration)]));
 };
 // A take from the history goes back on the timeline in place of the current voice, with its own word timings.
 const restoreTake=async(takeId:string)=>{
  const take=await api<{media_id:string;name:string;label:string;text:string;duration:number;media_url:string;words:Word[]|null}>(`/montage/projects/${projectId}/voice/takes/${takeId}`);
  placeVoice({media:{id:take.media_id,title:take.name||take.label,duration:take.duration,media_url:take.media_url},label:take.label,words:take.words},take.text,tr("Дубль на таймлайне · {0}",[seconds(take.duration)]));
 };
 const generateVoice=async(request:VoiceRequest)=>{
  if(voiceInFlight.current)return false;
  voiceInFlight.current=true;
  setVoiceRequest(request.provider);
  setVoiceError('');
  setBusy(true);
  try{
   if(!(await flush()))return false;
   const path=`/montage/projects/${projectId}/voice`;
   if(request.provider==='voxcpm'){
    const form=new FormData();
    form.set('text',request.text);
    if('voiceId' in request.source)form.set('voice_id',request.source.voiceId);
    else form.set('reference',request.source.wave,'reference.wav');
    const result=await api<VoiceResult>(path+'/voxcpm',{method:'POST',body:form});
    placeVoice(result,request.text);
   }else{
    const result:VoiceResult=await post(path,request.body);
    placeVoice(result,request.body.text);
   }
   return true;
  }catch(e:any){
   if(request.provider==='voxcpm')setVoiceError(e.message);
   else toast(e.message,true);
   return false;
  }finally{voiceInFlight.current=false;setVoiceRequest(null);setBusy(false)}
 };
 const applyVariant=(v:Variant)=>{
  const current=plan.audio.find(a=>a.kind==='music');
  const length=+Math.max(.5,Math.min(v.duration,total||v.duration)).toFixed(2);
  const lane=current?laneOf(current):freeLane(plan.audio.filter(a=>a.kind!=='music'),0,length);
  const item:AudioItem={id:uid(),kind:'music',label:v.label,media_id:v.id,at:0,offset:0,duration:length,volume:current?.volume??.35,fade_in:0,fade_out:+Math.min(2,length/4).toFixed(2),lane};
  setMedia(m=>({...m,[item.id]:{title:tr("AI-музыка · {0}",[v.label]),duration:v.duration,media_url:v.media_url}}));
  update(p=>({...p,audio:[...p.audio.filter(a=>a.kind!=='music'),item],audio_lanes:Math.max(laneCount(p),lane+1)}));
  setSelectedAudio(item.id);
 };
 const reveal=async()=>{if(!project.last_render)return;try{await post(`/jobs/${project.last_render.id}/reveal`)}catch(e:any){toast(e.message,true)}};

 const wordsFor=(c:ClipItem)=>plan.caption_edits[c.id]||(project.words?.[c.id]??null);
 const voiceSource=plan.caption_source==='voice'&&plan.audio.some(a=>a.kind==='voice');
 const voiceWords=voiceTimeline(plan,starts,total,project.voice_words);
 const needVoice=voiceSource&&plan.subtitles.enabled&&plan.audio.some(a=>a.kind==='voice'&&!plan.voice_edits?.[a.media_id]&&project.voice_words?.[a.media_id]==null);
 const needWords=plan.subtitles.enabled&&!voiceSource?plan.clips.filter(c=>c.captions&&!plan.caption_edits[c.id]&&project.words?.[c.id]==null):[];
 const motionOn=plan.subtitles.enabled&&plan.subtitles.mode==='motion';
 const motionSettings:MotionSettings={...DEFAULT_MOTION,...(plan.subtitles.motion||{}),sfx:{...DEFAULT_MOTION.sfx,...(plan.subtitles.motion?.sfx||{})}};
 const captionWords=motionTimelineWords(plan,wordsFor,voiceSource?voiceWords||[]:null);
 // The spec object only changes when something that affects the picture changes.
 let motionSpec:MotionSpec|null=null;
 if(motionOn&&captionWords.length){
  const [W,H]=VIDEO_SIZES[plan.format];
  const next:MotionSpec={width:W,height:H,fps:plan.fps,duration:r3(total),format:plan.format,motion:motionSettings,words:captionWords,faces:motionSettings.avoid_faces&&faces.key===faceKey?faces.faces:[]};
  const key=JSON.stringify(next);
  if(key!==motionCache.current.key)motionCache.current={key,spec:next};
  motionSpec=motionCache.current.spec;
 }

 return <>
  <div className="montage-header">
   <Button size="icon" variant="ghost" aria-label={tr("Все монтажи")} onClick={async()=>{await flush();onClose()}}><ArrowLeft size={18}/></Button>
   <input className="montage-title" aria-label={tr("Название монтажа")} value={title} maxLength={120} onChange={e=>{setTitle(e.target.value);setSaveState('dirty')}}/>
   <span className={'save-state '+saveState} title={saveError}>{saveState==='saving'?<><Loader2 size={13} className="spin"/>{tr("Сохраняю…")}</>:saveState==='dirty'?tr("Изменено"):saveState==='error'?<><AlertCircle size={13}/>{tr("Не сохранено")}</>:<><Check size={13}/>{tr("Сохранено")}</>}</span>
   <div className="montage-header-actions">
    <span className="muted">{plan.clips.length} {tr("клипов ·")} {time(total)}</span>
    <RenderMenu project={project} job={renderJob} open={renderOpen} setOpen={setRenderOpen} showResult={showResult} setShowResult={setShowResult} onReveal={reveal} onQueue={onQueue}/>
    <Button variant="default" disabled={busy||!!activeRender||!plan.clips.length} onClick={createVideo}>{activeRender?<Loader2 size={15} className="spin"/>:<Clapperboard size={15}/>}{activeRender?tr("Создаётся…"):tr("Создать видео")}</Button>
   </div>
  </div>
  {saveState==='error'&&<div className="error-banner"><AlertCircle size={16}/><span>{saveError}</span></div>}

  <div className="montage-grid">
   <div className="montage-preview">
    <PreviewToolbar plan={plan} onChange={patch=>{if(patch.format&&patch.format!==plan.format)setShowResult(false);update(p=>({...p,...patch}))}}/>
    <Player ref={player} plan={plan} media={media} starts={starts} total={total} wordsFor={wordsFor} timelineWords={voiceSource?voiceWords||[]:null} result={showResult&&project.video_url?project.video_url+'?v='+project.revision+(project.last_render?.id||''):null} onTime={setPlayhead} motion={motionSpec} toast={toast}/>
   </div>

   <div className="edit-panel montage-panel">
    <div className="editor-tabs">{[['clips',tr("1 · Клипы"),Scissors],['audio',tr("2 · Звук"),AudioLines],['subtitles',tr("3 · Субтитры"),Subtitles]].map(([id,label,Icon]:any)=><button key={id} className={tab===id?'selected':''} onClick={()=>setTab(id)}><Icon size={16}/>{label}</button>)}</div>
    <div className="edit-content">
     {tab==='clips'&&<ClipsPanel plan={plan} media={media} selected={selectedClip} onSelect={id=>{setSelected(id);const i=plan.clips.findIndex(c=>c.id===id);if(i>=0)player.current?.seek(starts[i])}} onAdd={addClips} onChange={changeClip} onMove={moveClip} onRemove={removeClip} onPicker={()=>setPickerOpen(true)} toast={toast} playhead={playhead} starts={starts}/>}
     {tab==='audio'&&<AudioPanel tab={audioTab} onTab={setAudioTab}
      music={<MusicGenerator total={total} job={musicJob} variants={project.music_variants||[]} current={plan.audio.find(a=>a.kind==='music')} busy={busy} onGenerate={generateMusic} onUse={applyVariant}/>}
      voice={<VoiceoverGenerator current={currentVoice} mediaUrl={currentVoice&&media[currentVoice.id]?.media_url} previousText={project.last_voice?.text}
       draftRef={voiceDraft} busy={busy} active={audioTab==='voice'} provider={voiceProvider} onProvider={setVoiceProvider}
       reference={voiceReference} onReference={setVoiceReference} generatingLocal={voiceRequest==='voxcpm'}
       error={voiceError} onClearError={()=>setVoiceError('')} onGenerate={generateVoice}
       takes={<VoiceTakes projectId={projectId} currentMediaId={currentVoice?.media_id??null} refreshKey={(currentVoice?.media_id||'')+'|'+(voiceRequest||'')} busy={busy||!!voiceRequest} onUse={restoreTake}/>}/>}
      onDuck={v=>update(p=>({...p,duck:v}))} plan={plan} media={media} setMedia={setMedia} total={total} playhead={playhead} selected={selectedAudio} onSelect={setSelectedAudio}
      onAdd={item=>{update(p=>({...p,audio:[...p.audio,item],audio_lanes:Math.min(MAX_LANES,Math.max(laneCount(p),laneOf(item)+1))}));setSelectedAudio(item.id)}}
      onChange={changeAudio} onRemove={id=>update(p=>({...p,audio:p.audio.filter(a=>a.id!==id)}))} onNormalize={v=>update(p=>({...p,normalize:v}))} toast={toast}/>}
     {tab==='subtitles'&&<SubtitlesPanel motionWords={captionWords} backdrop={plan.clips[0]?media[plan.clips[0].id]?.thumbnail_url:null} starts={starts} playhead={playhead} onSeek={t=>player.current?.seek(t)} plan={plan} media={media} templates={templates} style={style} needWords={needWords} needVoice={needVoice} voiceWords={project.voice_words||{}} onSource={v=>{setShowResult(false);update(p=>({...p,caption_source:v}))}} onVoiceEdit={(id,words)=>update(p=>{const edits={...(p.voice_edits||{})};if(words)edits[id]=words;else delete edits[id];return {...p,voice_edits:edits}})} wordsFor={wordsFor} recognizing={!!activeWords} wordsJob={wordsJob} busy={busy} onRecognize={recognize} onLanguage={v=>update(p=>({...p,language:v}))} onEdit={(id,words)=>update(p=>{const edits={...p.caption_edits};if(words)edits[id]=words;else delete edits[id];return {...p,caption_edits:edits}})}/>}
    </div>
   </div>
  </div>

  <MontageDock><Timeline plan={plan} media={media} total={total} starts={starts} playhead={playhead} selected={selected} selectedAudio={selectedAudio}
   onSeek={t=>{if(total>0)player.current?.seek(Math.min(t,total));if(t>=total)setPlayhead(t)}} onSelectClip={id=>{setSelected(id);setTab('clips')}} onSelectAudio={id=>{
    setSelectedAudio(id);setTab('audio');setAudioTab(plan.audio.find(a=>a.id===id)?.kind??'music');
   }} onReorder={reorder} onTrim={trimClip} onMoveAudio={moveAudio} onTrimAudio={changeAudio} onAddLane={addLane} onRemoveLane={removeLane}/></MontageDock>

  {pickerOpen&&<LibraryPicker clips={clips} sources={sources} onClose={()=>setPickerOpen(false)} onAdd={items=>{addClips(items);toast(tr("Добавлено клипов: {0}",[items.length]))}}/>}
 </>;
}

/* ------------------------------------------------------------ player */

type PlayerHandle={seek:(t:number)=>void;showFrame:(clipIndex:number,mediaTime:number)=>void};

/* Added sound (voiceover, music, files) is fetched and decoded in full before playback and scheduled on the
   Web Audio clock. During video buffering the mix stops and is rescheduled from the video position. */
/** A Motion 3D sound effect placed on the timeline (no fades, no ducking: its gain already accounts for speech). */
type ExtraSound={id:string;url:string;at:number;offset:number;duration:number;volume:number};
type NativeVoiceBridge={postMessage:(message:{action:string;[key:string]:unknown})=>Promise<boolean>};
const desktopVoice=()=>(window as Window&{webkit?:{messageHandlers?:{montageVoice?:NativeVoiceBridge}}}).webkit?.messageHandlers?.montageVoice;

function wakeAudio(context:AudioContext):Promise<void>{
 const initial=context.currentTime;
 return new Promise((resolve,reject)=>{
  const finish=(error?:unknown)=>{clearTimeout(timeout);clearInterval(check);error?reject(error):resolve()};
  const timeout=window.setTimeout(()=>finish(new Error('Audio clock did not start')),2000);
  // WebKit can report "running" while its audio clock is still stopped after an interruption.
  const check=window.setInterval(()=>{if(context.state==='running'&&context.currentTime>initial)finish()},32);
  if(context.state!=='running')context.resume().catch(finish);
 });
}

function useAudioEngine(plan:Plan,media:Record<string,MediaInfo>,extra:ExtraSound[]=[],rate=1){
 const ctx=useRef<AudioContext|null>(null);
 const decoder=useRef<OfflineAudioContext|null>(null);
 const replaceOutput=useRef(false);
 const lastClock=useRef({time:-1,changedAt:0});
 const loading=useRef(new Map<string,Promise<AudioBuffer|null>>());
 const decoded=useRef(new Map<string,AudioBuffer>());
 const live=useRef<{src:AudioBufferSourceNode;gain:GainNode;item:AudioItem|ExtraSound}[]>([]);
 const extraRef=useRef(extra);extraRef.current=extra;
 const rateRef=useRef(rate);rateRef.current=rate;
 const base=useRef<{clock:number;t:number}|null>(null);
 const native=useRef<{t:number;clock:number;items:AudioItem[];levels:string;checkedAt:number;failed:boolean}|null>(null);
 const preparedMedia=useRef('');
 const planRef=useRef(plan);planRef.current=plan;
 const load=(url:string)=>{
  let job=loading.current.get(url);
  if(!job){
   job=fetch(url).then(r=>{if(!r.ok)throw new Error(String(r.status));return r.arrayBuffer()})
    .then(data=>{
     const Offline=window.OfflineAudioContext||(window as any).webkitOfflineAudioContext;
     const c=decoder.current??(decoder.current=new Offline(1,1,44100));
     return c.decodeAudioData(data);
    }).then(buffer=>{decoded.current.set(url,buffer);return buffer})
    .catch(()=>{loading.current.delete(url);return null});
   loading.current.set(url,job);
  }
  return job;
 };
 const urlOf=(a:AudioItem|ExtraSound)=>'url' in a?a.url:media[a.id]?.media_url||null;
 const bridge=desktopVoice();
 const nativeVoice=(a:AudioItem)=>!!bridge&&a.kind==='voice'&&urlOf(a)===`/api/montage/media/${a.media_id}/file`;
 const nativeMedia=[...new Set(plan.audio.filter(nativeVoice).map(a=>a.media_id))];
 const mediaKey=nativeMedia.join('|');
 const urls=[...new Set([...plan.audio.filter(a=>!nativeVoice(a)).map(urlOf),...extra.map(urlOf)].filter(Boolean) as string[])];
 // Preload as soon as a track appears (a new voiceover is ready before the first ▶).
 useEffect(()=>{urls.forEach(load)},[urls.join('|')]);
 const level=(item:AudioItem|ExtraSound,t:number)=>{
  if('url' in item)return item.volume;
  const local=t-item.at;let fade=1;
  if(item.fade_in>0)fade=Math.min(fade,local/item.fade_in);
  if(item.fade_out>0)fade=Math.min(fade,(item.duration-local)/item.fade_out);
  return Math.max(0,item.volume*clamp(fade,0,1)*duckFactor(planRef.current,item,t));
 };
 const stopMix=useCallback(()=>{for(const n of live.current){try{n.src.stop()}catch{}n.src.disconnect();n.gain.disconnect()}live.current=[];base.current=null},[]);
 const stop=useCallback(()=>{
  stopMix();
  if(native.current){native.current=null;desktopVoice()?.postMessage({action:'stop'}).catch(()=>{})}
 },[stopMix]);
 const invalidate=useCallback(()=>{replaceOutput.current=true},[]);
 const start=(t:number)=>{
  stopMix();const c=ctx.current;
  const rate=rateRef.current;
  if(bridge&&(nativeMedia.length||native.current)){
   const items=planRef.current.audio.filter(a=>nativeVoice(a)&&t<a.at+a.duration);
   const tracks=items.map(item=>{
    const skip=Math.max(0,t-item.at);
    return {key:item.id,media:item.media_id,offset:item.offset+skip,length:item.duration-skip,
     delay:Math.max(0,item.at-t)/rate,gain:level(item,Math.max(t,item.at))};
   });
   const session={t,clock:performance.now()+25,items,levels:'',checkedAt:0,failed:false};
   native.current=session;
   bridge.postMessage({action:'start',rate,tracks}).catch(()=>{session.failed=true});
  }
  if(c?.state!=='running')return;
  for(const item of [...planRef.current.audio,...extraRef.current]){
   if(!('url' in item)&&nativeVoice(item))continue;
   const url=urlOf(item);const buffer=url?decoded.current.get(url):undefined;
   if(!buffer||t>=item.at+item.duration)continue;
   const skip=Math.max(0,t-item.at),length=item.duration-skip;
   if(length<=.01||item.offset+skip>=buffer.duration)continue;
   const gain=c.createGain();gain.gain.value=level(item,Math.max(t,item.at));
   const src=c.createBufferSource();src.buffer=buffer;src.playbackRate.value=rate;src.connect(gain);gain.connect(c.destination);
   src.start(c.currentTime+Math.max(0,item.at-t)/rate,item.offset+skip,length);
   live.current.push({src,gain,item});
  }
  base.current={clock:c.currentTime,t};
 };
 const position=()=>base.current&&ctx.current?base.current.t+(ctx.current.currentTime-base.current.clock)*rateRef.current:null;
 /** Called on every player tick: re-sync only on real drift (>0.2 s), otherwise just update volumes. */
 const follow=(t:number,canResync=true)=>{
  const session=native.current,now=performance.now(),c=ctx.current;
  if(session?.failed)return false;
  if(urls.length){
   if(c?.state!=='running')return false;
   if(c.currentTime===lastClock.current.time){if(now-lastClock.current.changedAt>=750)return false}
   else lastClock.current={time:c.currentTime,changedAt:now};
  }
  if(!urls.length&&!nativeMedia.length)return true;
  const at=urls.length?position():session&&session.t+Math.max(0,now-session.clock)/1000*rateRef.current;
  if(at===null||(canResync&&Math.abs(at-t)>.2)){start(t);return true}
  if(c?.state==='running')for(const n of live.current)n.gain.gain.setTargetAtTime(level(n.item,at),c.currentTime,.04);
  if(session?.items.length&&now-session.checkedAt>=65){
   session.checkedAt=now;
   const levels=Object.fromEntries(session.items.map(item=>[item.id,Math.round(level(item,Math.max(t,item.at))*1000)/1000]));
   const key=JSON.stringify(levels);
   if(key!==session.levels){session.levels=key;bridge?.postMessage({action:'levels',levels}).catch(()=>{})}
  }
  return true;
 };
 // Call inside Play's user gesture so WebKit can open a new output after losing the previous one.
 const prepare=async()=>{
  const voices=bridge&&mediaKey!==preparedMedia.current?bridge.postMessage({action:'prepare',media:nativeMedia}).then(()=>{preparedMedia.current=mediaKey}):Promise.resolve();
  let c=ctx.current;
  if(!c||replaceOutput.current||c.state==='closed'||String(c.state)==='interrupted'){
   stop();
   if(c&&c.state!=='closed')c.close().catch(()=>{});
   const Context=window.AudioContext||(window as any).webkitAudioContext;
   c=ctx.current=new Context() as AudioContext;
   replaceOutput.current=false;
   lastClock.current={time:-1,changedAt:0};
  }
  const output=wakeAudio(c).catch(error=>{if(ctx.current===c)invalidate();throw error});
  if(!urls.length){output.catch(()=>{});await voices;return}
  const [,buffers]=await Promise.all([output,Promise.all(urls.map(load)),voices]);
  if(buffers.some(buffer=>!buffer))throw new Error('Preview audio could not be loaded');
 };
 useEffect(()=>()=>{stop();ctx.current?.close().catch(()=>{})},[]);
 const ready=()=>mediaKey===preparedMedia.current&&(!urls.length||(!replaceOutput.current&&ctx.current?.state==='running'&&urls.every(u=>decoded.current.has(u))));
 return {start,stop,follow,prepare,invalidate,ready};
}
const Player=React.forwardRef<PlayerHandle,{plan:Plan;media:Record<string,MediaInfo>;starts:number[];total:number;wordsFor:(c:ClipItem)=>Word[]|null;timelineWords:Word[]|null;result:string|null;onTime:(t:number)=>void;motion:MotionSpec|null;toast:(text:string,error?:boolean)=>void}>(function Player({plan,media,starts,total,wordsFor,timelineWords,result,onTime,motion,toast},ref){
 const firstVideo=useRef<HTMLVideoElement>(null),secondVideo=useRef<HTMLVideoElement>(null),frame=useRef<HTMLDivElement>(null);
 const videoAt=useCallback((slot:number)=>slot===0?firstVideo.current:secondVideo.current,[]);
 const [rate,setRate]=useState(1),[motionTimeline,setMotionTimeline]=useState<MotionTimeline|null>(null),[meta,setMeta]=useState<SfxMeta|null>(null);
 useEffect(()=>{if(motion&&motion.motion.sfx.enabled&&!meta)sfxMeta().then(setMeta).catch(()=>{})},[motion?.motion.sfx.enabled]);
 // Motion 3D sound effects play through the same Web Audio clock as the voiceover and music.
 const sfx=useMemo<ExtraSound[]>(()=>{
  if(!motion||!motionTimeline||!meta)return [];
  return motionTimeline.sfx.map((e,i)=>{const m=meta[e.kind];if(!m)return null;const at=e.t-m.anchor;return {id:'sfx'+i,url:m.url,at:Math.max(0,at),offset:Math.max(0,-at),duration:Math.max(.05,m.duration-Math.max(0,-at)),volume:e.gain}}).filter(Boolean) as ExtraSound[];
 },[motion,motionTimeline,meta]);
 const engine=useAudioEngine(plan,media,sfx,rate);
 const [cursor,setCursor]=useState({index:0,slot:0}),[playing,setPlaying]=useState(false),[now,setNow]=useState(0),[frameWidth,setFrameWidth]=useState(300),[warming,setWarming]=useState(false);
 const active=useRef(cursor);
 const activeVideo=useCallback(()=>videoAt(active.current.slot),[videoAt]);
 const selectClip=(i:number,slot=active.current.slot)=>{const next={index:i,slot};active.current=next;setCursor(next)};
 const {index,slot}=cursor;
 const [renderedSize,setRenderedSize]=useState<{src:string;width:number;height:number}|null>(null);
 const nowRef=useRef(0),playingRef=useRef(false),warmingRef=useRef(false);
 const attempt=useRef(0),buffering=useRef(false),waitingForNext=useRef(false),lastReport=useRef(0);
 const primed=useRef(new WeakSet<HTMLVideoElement>());
 const pending=useRef<number|null>(null);
 const clip=plan.clips[index];
 const info=clip?media[clip.id]:undefined;
 const upcoming=plan.clips[index+1];
 const upcomingUrl=upcoming&&media[upcoming.id]?.media_url;
 const {stop,invalidate}=engine;
 const pausePreview=useCallback(()=>{
  attempt.current++;
  playingRef.current=false;warmingRef.current=false;buffering.current=false;waitingForNext.current=false;
  firstVideo.current?.pause();secondVideo.current?.pause();stop();setPlaying(false);setWarming(false);
 },[stop]);
 useEffect(()=>{
  const leave=()=>{invalidate();if(playingRef.current||warmingRef.current)pausePreview()};
  const visibility=()=>{if(document.hidden)leave()};
  window.addEventListener('blur',leave);
  window.addEventListener('factory-preview-inactive',leave);
  document.addEventListener('visibilitychange',visibility);
  return()=>{window.removeEventListener('blur',leave);window.removeEventListener('factory-preview-inactive',leave);document.removeEventListener('visibilitychange',visibility);attempt.current++};
 },[invalidate,pausePreview]);
 useEffect(()=>{if(result)pausePreview()},[result,pausePreview]);
 useEffect(()=>{if(index>0&&index>=plan.clips.length)selectClip(0)},[plan.clips.length,index]);
 useEffect(()=>{const el=frame.current;if(!el)return;const ro=new ResizeObserver(()=>setFrameWidth(el.clientWidth));ro.observe(el);return()=>ro.disconnect()},[result]);
 const report=(t:number)=>{nowRef.current=t;lastReport.current=performance.now();setNow(t);onTime(t)};
 const seek=(t:number)=>{
  t=clamp(t,0,Math.max(0,total-.01));
  let i=starts.findIndex((s,n)=>t>=s&&t<s+plan.clips[n].end-plan.clips[n].start);if(i<0)i=Math.max(0,plan.clips.length-1);
  const c=plan.clips[i];if(!c)return;
  const local=c.start+(t-starts[i]);
  waitingForNext.current=false;
  if(playingRef.current){buffering.current=true;stop()}
  const el=activeVideo();
  if(i!==active.current.index){pending.current=local;selectClip(i)}else if(el){
   el.currentTime=local;
   if(!el.seeking){buffering.current=false;if(playingRef.current&&el.paused)playVideo(el);else if(playingRef.current)engine.start(t)}
  }
  report(t);
 };
 const showFrame=(i:number,mediaTime:number)=>{
  if(playingRef.current||warmingRef.current)pausePreview();
  const el=activeVideo();
  if(i!==active.current.index){pending.current=mediaTime;selectClip(i)}else if(el)el.currentTime=mediaTime;
  const c=plan.clips[i];if(c)report((starts[i]||0)+clamp(mediaTime-c.start,0,c.end-c.start));
 };
 React.useImperativeHandle(ref,()=>({seek,showFrame}));
 // Edits during playback (volume, position, a new track) take effect immediately.
 const audioKey=JSON.stringify(plan.audio)+'|'+String(plan.duck)+'|'+sfx.map(x=>x.at.toFixed(3)+x.volume).join(',')+'|'+rate;
 useEffect(()=>{for(const el of [firstVideo.current,secondVideo.current])if(el)el.playbackRate=rate},[rate]);
 // The motion layer reads the picture's own clock: the frame shown is the frame exported.
 const motionTime=()=>{const el=activeVideo(),i=active.current.index,c=plan.clips[i];if(!el||!c||pending.current!==null||waitingForNext.current)return nowRef.current;return (starts[i]||0)+clamp(el.currentTime-c.start,0,c.end-c.start)};
 useEffect(()=>{if(playingRef.current&&!buffering.current)engine.start(nowRef.current)},[audioKey]);
 const applyVolume=(el:HTMLVideoElement,c:ClipItem)=>{el.muted=c.muted;el.volume=clamp(c.volume,0,1)};
 useEffect(()=>{const el=activeVideo();if(el&&clip)applyVolume(el,clip)},[slot,clip?.id,clip?.muted,clip?.volume]);
 const playVideo=(el:HTMLVideoElement)=>{
  const mine=attempt.current;
  el.play().catch(()=>{if(mine===attempt.current&&el===activeVideo()&&playingRef.current)pausePreview()});
 };
 const onLoaded=(el:HTMLVideoElement)=>{
  const isActive=el===activeVideo(),c=plan.clips[active.current.index+(isActive?0:1)];
  if(!c||el.currentSrc!==el.src)return;
  el.playbackRate=rate;
  if(!isActive){el.currentTime=c.start;return}
  applyVolume(el,c);el.currentTime=pending.current??c.start;pending.current=null;
  if(playingRef.current)playVideo(el);
 };
 // A reused URL does not emit loadedmetadata when the next edit uses another part of that file.
 useEffect(()=>{
  const el=videoAt(1-slot);
  if(el&&upcomingUrl&&el.readyState>=1&&el.currentSrc===el.src&&upcoming&&Math.abs(el.currentTime-upcoming.start)>.005)el.currentTime=upcoming.start;
 },[slot,upcoming?.id,upcoming?.start,upcomingUrl,result]);
 useEffect(()=>{
  const el=activeVideo();
  if(pending.current!==null&&el&&el.readyState>=1&&el.currentSrc===el.src)onLoaded(el);
 },[index,slot,result]);
 const onWaiting=(el:HTMLVideoElement)=>{if(el===activeVideo()&&playingRef.current){buffering.current=true;stop()}};
 const onPlaying=(el:HTMLVideoElement)=>{
  if(el===activeVideo()&&playingRef.current&&buffering.current&&pending.current===null&&!waitingForNext.current){buffering.current=false;engine.start(motionTime())}
 };
 const onPause=(e:React.SyntheticEvent<HTMLVideoElement>)=>{
  const el=e.currentTarget;
  if(playingRef.current&&pending.current===null&&!waitingForNext.current&&el===activeVideo()&&el.paused&&!el.ended){invalidate();pausePreview()}
 };
 const advance=()=>{
  const {slot,index}=active.current,next=plan.clips[index+1],url=next&&media[next.id]?.media_url;
  const old=videoAt(slot),el=videoAt(1-slot);
  if(!el||!url){pausePreview();return true}
  if(el.error){pausePreview();return true}
  if(el.getAttribute('src')!==url||el.currentSrc!==el.src||el.readyState<2||el.seeking||Math.abs(el.currentTime-next.start)>.05)return false;
  waitingForNext.current=false;
  selectClip(index+1,1-slot);
  old?.pause();applyVolume(el,next);el.playbackRate=rate;
  report(starts[index+1]);
  playVideo(el);
  return true;
 };
 const onTick=()=>{
  if(!playingRef.current)return;
  if(waitingForNext.current){advance();return}
  const el=activeVideo(),i=active.current.index,c=plan.clips[i];
  if(!el||!c||pending.current!==null||(!el.ended&&(buffering.current||el.paused||el.seeking)))return;
  if(el.currentTime<c.start-.3&&!el.seeking){el.currentTime=c.start;return}
  const t=starts[i]+clamp(el.currentTime-c.start,0,c.end-c.start);
  nowRef.current=t;
  if(performance.now()-lastReport.current>=80)report(t);
  // Keep the mix continuous during a ready cut. Correct any small clock drift away from the seam.
  const nearCut=(i>0&&el.currentTime-c.start<.22*rate)||(i+1<plan.clips.length&&c.end-el.currentTime<.22*rate);
  if(!engine.follow(t,!nearCut)){invalidate();pausePreview();toast(tr("Не удалось запустить предпросмотр. Нажмите Play, чтобы повторить."),true);return}
  if(el.ended||el.currentTime>=c.end-.01){
   if(i+1>=plan.clips.length){report(total);pausePreview();return}
   if(!advance()){
    waitingForNext.current=true;onWaiting(el);el.pause();report(starts[i+1]);
   }
  }
 };
 const toggle=async()=>{
  const el=activeVideo();if(!el||!clip||warmingRef.current)return;
  if(playingRef.current){pausePreview();return}
  const mine=++attempt.current;
  const warmup=!engine.ready();
  warmingRef.current=true;setWarming(warmup);
  if(nowRef.current>=total-.05)seek(0);
  applyVolume(el,clip);
  // WebKit grants playback permission per element, so unlock the muted standby in the same gesture.
  const other=videoAt(1-active.current.slot);
  if(other&&upcoming&&other.getAttribute('src')&&!primed.current.has(other)){
   other.play().then(()=>{
    primed.current.add(other);
    // Let WebKit present the first frame before pausing the standby's playback clock.
    requestAnimationFrame(()=>{
     if(other===activeVideo()||!other.isConnected)return;
     other.pause();
     const next=plan.clips[active.current.index+1];
     if(next&&other.currentSrc===other.src&&Math.abs(other.currentTime-next.start)>.005)other.currentTime=next.start;
    });
   }).catch(()=>{});
  }
  // Both unlocks run in the user gesture. Wait for the audio clock before starting the mix.
  const audio=engine.prepare();
  const picture=el.play().then(()=>{if(warmup&&mine===attempt.current)el.pause()});
  try{
   await Promise.all([audio,picture]);
   const target=activeVideo();
   if(mine!==attempt.current||!target)return;
   if(warmup||target!==el)await target.play();
   if(mine!==attempt.current||target!==activeVideo())return;
   playingRef.current=true;setPlaying(true);buffering.current=false;engine.start(motionTime());
  }catch{
   if(mine!==attempt.current)return;
   pausePreview();toast(tr("Не удалось запустить предпросмотр. Нажмите Play, чтобы повторить."),true);
  }finally{
   if(mine===attempt.current){warmingRef.current=false;setWarming(false)}
  }
 };
 useEffect(()=>{
  if(!playing)return;
  let frame=0;
  const tick=()=>{frame=requestAnimationFrame(tick);onTick()};
  frame=requestAnimationFrame(tick);
  return()=>cancelAnimationFrame(frame);
 },[playing,plan,media,audioKey]);
 const [outputWidth,outputHeight]=VIDEO_SIZES[plan.format];
 const currentRender=renderedSize?.src===result?renderedSize:null;
 const width=currentRender?.width??outputWidth,height=currentRender?.height??outputHeight;
 const frameStyle:React.CSSProperties&{'--frame-ratio':number}={aspectRatio:`${width} / ${height}`,'--frame-ratio':width/height};
 const fitClass=plan.fit==='fill'?'cover':'contain';

 // Live caption approximation (the MP4 uses the exact server renderer).
 const caption=useMemo(()=>{
  if(!plan.subtitles.enabled||!clip||plan.subtitles.mode==='motion')return null;
  const per=plan.subtitles.template==='single'?1:plan.subtitles.words;
  // Voiceover captions live on the montage timeline; clip captions in each clip's media time.
  const fromVoice=timelineWords!==null;
  if(!fromVoice&&!clip.captions)return null;
  const words=fromVoice?timelineWords:wordsFor(clip);if(!words)return null;
  const local=fromVoice?now:clip.start+(now-(starts[index]||0));
  const inside=fromVoice?words:words.filter(w=>w.start>=clip.start-.03&&w.end<=clip.end+.03);
  const groups=groupWords(inside,per);
  const g=groups.findIndex(group=>local>=group[0].start&&local<=group[group.length-1].end);
  if(g<0)return null;
  return {words:groups[g],active:groups[g].findIndex(w=>local>=w.start&&local<w.end),group:g};
 },[now,plan.subtitles,clip,index,timelineWords]);
 const s=plan.subtitles;const scale=frameWidth*Math.min(1,outputHeight/outputWidth)/1080;
 const font=FONT[s.template]||FONT.bold;

 if(result)return <div className="montage-player-wrap"><div className="montage-frame result" data-landscape={width>height||undefined} style={frameStyle}>
  <video key={result} src={result} controls autoPlay playsInline onLoadedMetadata={e=>{const {videoWidth,videoHeight}=e.currentTarget;if(videoWidth&&videoHeight)setRenderedSize({src:result,width:videoWidth,height:videoHeight})}}/>
 </div><p className="preview-note">{tr("Готовый MP4 — ровно то, что будет опубликовано.")}</p></div>;
 return <div className="montage-player-wrap">
  <div ref={frame} className={'montage-frame '+(plan.fit==='blur'?'with-backdrop':'')} data-landscape={width>height||undefined} style={frameStyle} onClick={toggle}>
   {plan.fit==='blur'&&info?.thumbnail_url&&<img className="montage-blur" src={info.thumbnail_url} alt=""/>}
   {[firstVideo,secondVideo].map((ref,i)=>{const shown=i===slot;const src=shown?info?.media_url:upcomingUrl;
    return <video key={i} ref={ref} className={'montage-clip-video'+(shown?'':' standby')} aria-hidden={!shown} src={src||undefined} preload="auto" playsInline muted={!shown||!!clip?.muted}
     style={{objectFit:fitClass}} onLoadedMetadata={e=>onLoaded(e.currentTarget)} onWaiting={e=>{if(e.currentTarget.readyState<3)onWaiting(e.currentTarget)}} onSeeking={e=>onWaiting(e.currentTarget)}
     onSeeked={e=>{const el=e.currentTarget;if(el===activeVideo()&&playingRef.current&&!waitingForNext.current){if(el.paused)playVideo(el);else if(el.readyState>=3)onPlaying(el)}}}
     onPlaying={e=>onPlaying(e.currentTarget)} onPause={onPause} onError={e=>{if(e.currentTarget===activeVideo()&&playingRef.current)pausePreview()}}
     onEnded={e=>{if(e.currentTarget===activeVideo())onTick()}}/>})}
   {(!clip||!info?.media_url)&&<div className="montage-frame-empty"><Film size={34} strokeWidth={1}/><span>{plan.clips.length?tr("Клип недоступен"):tr("Добавьте клипы — здесь появится просмотр")}</span></div>}
   {caption&&<div className={'montage-caption t-'+s.template} style={{top:`${s.position*100}%`,fontFamily:font.family,fontWeight:font.weight,fontSize:Math.max(8,s.size*scale),color:s.color,textTransform:s.uppercase?'uppercase':'none',WebkitTextStroke:s.outline?`${Math.max(.5,s.outline*scale)}px #000`:undefined,['--accent' as any]:s.accent,paintOrder:'stroke fill'}}>
    {caption.words.map((w,n)=><span key={n} className={n===caption.active?'active':''} style={s.template==='single'?{color:caption.group%2?s.accent:s.color}:undefined}>{w.word}</span>)}
   </div>}
   {motion&&<React.Suspense fallback={null}><MotionOverlay spec={motion} getTime={motionTime} onTimeline={setMotionTimeline}/></React.Suspense>}
   {!playing&&clip&&<span className="montage-play-badge">{warming?<Loader2 size={22} className="spin"/>:<Play size={22} fill="currentColor"/>}</span>}
   {warming&&<span className="montage-warming" role="status">{tr("Загружаю звук…")}</span>}
  </div>
  <div className="montage-controls">
   <Button size="icon" aria-label={playing?tr("Пауза"):tr("Смотреть")} onClick={toggle} disabled={!clip}>{warming?<Loader2 size={16} className="spin"/>:playing?<Pause size={16}/>:<Play size={16}/>}</Button>
   <input type="range" aria-label={tr("Позиция")} min={0} max={Math.max(total,.1)} step={.05} value={Math.min(now,total)} onChange={e=>seek(+e.target.value)}/>
   <span className="montage-time">{time(now)} / {time(total)}</span>
   <Select className="montage-rate" aria-label={String(rate).replace('.',',')+'× · '+tr("Скорость просмотра")} value={rate} onChange={e=>setRate(+e.target.value)}>{[.5,1,1.5,2].map(v=><option key={v} value={v}>{String(v).replace('.',',')}×</option>)}</Select>
  </div>
 </div>;
});

/** Render state lives in the header: a small status chip that opens a popover with the MP4 actions. */
function RenderMenu({project,job,open,setOpen,showResult,setShowResult,onReveal,onQueue}:{project:Project;job?:Job;open:boolean;setOpen:(v:boolean)=>void;showResult:boolean;setShowResult:(v:boolean)=>void;onReveal:()=>void;onQueue:()=>void}){
 const box=useRef<HTMLDivElement>(null);
 const trigger=useRef<HTMLButtonElement>(null);
 const popoverId=useId();
 const dismiss=()=>{setOpen(false);trigger.current?.focus()};
 useEffect(()=>{
  if(!open)return;
  const outside=(e:PointerEvent)=>{if(box.current&&!box.current.contains(e.target as Node))setOpen(false)};
  const escape=(e:KeyboardEvent)=>{if(e.key==='Escape')dismiss()};
  document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);
  return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape)};
 },[open]);
 const running=!!job&&['Queued','Running','Paused'].includes(job.status);
 const failed=project.last_render?.status==='Failed';
 if(!running&&!project.video_url&&!failed)return null;
 const state=running?'running':failed&&!project.video_url?'error':project.stale?'stale':'ready';
 const label=running?(job!.status==='Queued'?tr("В очереди"):job!.status==='Paused'?tr("На паузе"):tr("Создаётся · {0}%",[Math.round(job!.progress)])):state==='error'?tr("Ошибка создания"):state==='stale'?tr("Видео устарело"):tr("Видео готово");
 return <div className="render-menu" ref={box}>
  <button ref={trigger} type="button" className={'render-chip '+state} aria-expanded={open} aria-controls={popoverId} aria-haspopup="dialog" onClick={()=>setOpen(!open)}>
   {running?<Loader2 size={14} className="spin"/>:state==='error'?<AlertCircle size={14}/>:<CheckCircle2 size={14}/>}{label}
  </button>
  <div id={popoverId} className="render-popover" data-open={open} inert={!open} role="dialog" aria-label={tr("Готовое видео")}>
   <div className="spread"><strong>{running?tr("Видео создаётся"):state==='error'?tr("Видео не создано"):tr("Видео готово")}</strong><CloseButton onClick={dismiss}/></div>
   {running&&<><small className="muted">{job!.stage==='Rendering'?tr("Склеиваю видео"):job!.stage==='Quality check'?tr("Проверяю файл"):job!.stage}</small><div className="progress"><i style={{width:Math.max(4,job!.progress)+'%'}}/></div><button className="text-link" onClick={onQueue}>{tr("Очередь")}</button></>}
   {!running&&project.stale&&project.video_url&&<p className="muted small-text">{tr("После создания были изменения — создайте заново")}</p>}
   {failed&&<p className="inline-error">{project.video_url?tr("Последняя попытка:")+' ':''}{project.last_render?.error||tr("Видео не создано")}</p>}
   {project.video_url&&!running&&<div className="button-row">
    <Button size="sm" onClick={()=>{setShowResult(!showResult);dismiss()}}>{showResult?<><Scissors size={13}/>{tr("Вернуться к монтажу")}</>:<><Play size={13}/>{tr("Смотреть MP4")}</>}</Button>
    <a className="button primary small" href={project.video_url+'?download=true'} download><Download size={14}/>{tr("Скачать MP4")}</a>
    <Button size="icon" variant="ghost" aria-label={REVEAL_LABEL()} title={REVEAL_LABEL()} onClick={onReveal}><FolderOpen size={16}/></Button>
   </div>}
  </div>
 </div>;
}

/** The timeline is docked to the bottom of the window; its height is published as --dock-h for the layout. */
function MontageDock({children}:{children:React.ReactNode}){
 const box=useRef<HTMLDivElement>(null),[height,setHeight]=useState(0);
 useEffect(()=>{
  const el=box.current;if(!el)return;
  const ro=new ResizeObserver(()=>{const h=el.offsetHeight;setHeight(h);document.documentElement.style.setProperty('--dock-h',h+'px')});
  ro.observe(el);
  return()=>{ro.disconnect();document.documentElement.style.removeProperty('--dock-h')};
 },[]);
 return <><div className="montage-dock-spacer" style={{height}}/><div className="montage-dock" ref={box}>{children}</div></>;
}

/* ------------------------------------------------------------ uploads */

function useUpload(toast:(t:string,e?:boolean)=>void){
 const [confirmed,setConfirmed]=useState(read(RIGHTS)!=='0'),[uploading,setUploading]=useState(false);
 const confirm=(v:boolean)=>{setConfirmed(v);write(RIGHTS,v?'1':'0')};
 const upload=async(files:File[])=>{
  if(!files.length)return [];
  setUploading(true);
  try{
   const form=new FormData();files.forEach(f=>form.append('files',f));form.append('confirmed',confirmed?'true':'false');
   const result:any[]=await api('/montage/media',{method:'POST',body:form});
   result.filter(r=>r.error).forEach(r=>toast(`${r.name}: ${r.error}`,true));
   return result.filter(r=>!r.error);
  }catch(e:any){toast(e.message,true);return []}finally{setUploading(false)}
 };
 return {confirmed,confirm,uploading,upload};
}

function RightsCheck({confirmed,onChange}:{confirmed:boolean;onChange:(v:boolean)=>void}){
 if(confirmed)return null;
 return <label className="check-row montage-rights"><input type="checkbox" checked={confirmed} onChange={e=>onChange(e.target.checked)}/>{tr("Подтверждаю, что у меня есть права на загружаемые видео и звук")}</label>;
}

/* ------------------------------------------------------------ clips */

function ClipsPanel({plan,media,selected,onSelect,onAdd,onChange,onMove,onRemove,onPicker,toast,playhead,starts}:{plan:Plan;media:Record<string,MediaInfo>;selected:ClipItem|null;onSelect:(id:string)=>void;onAdd:(items:any[])=>void;onChange:(id:string,p:Partial<ClipItem>)=>void;onMove:(id:string,d:number)=>void;onRemove:(id:string)=>void;onPicker:()=>void;toast:(t:string,e?:boolean)=>void;playhead:number;starts:number[]}){
 const input=useRef<HTMLInputElement>(null);
 const {confirmed,confirm,uploading,upload}=useUpload(toast);
 const pick=async(files:File[])=>{const done=await upload(files);onAdd(done.map(m=>({kind:'upload',id:m.id,start:0,end:+m.duration.toFixed(3),info:{title:m.name,duration:m.duration,has_audio:m.has_audio,media_url:m.media_url,thumbnail_url:m.thumbnail_url},captions:true})))};
 return <>
  <h2>{tr("Клипы")}</h2>
  <p className="muted">{tr("Добавьте ролики — они склеятся по порядку сверху вниз. Порядок можно менять стрелками или перетаскиванием на ленте внизу.")}</p>
  <RightsCheck confirmed={confirmed} onChange={confirm}/>
  <div className="montage-add">
   <button className="montage-add-button" disabled={!confirmed||uploading} onClick={()=>input.current?.click()}>{uploading?<Loader2 size={20} className="spin"/>:<Upload size={20}/>}<strong>{uploading?tr("Загружаю…"):tr("С компьютера")}</strong><small>MP4, MOV, MKV, WebM</small></button>
   <button className="montage-add-button" onClick={onPicker}><Library size={20}/><strong>{tr("Из библиотеки")}</strong><small>{tr("Найденные моменты и готовые клипы")}</small></button>
   <input ref={input} type="file" multiple accept=".mp4,.mov,.mkv,.webm" hidden onChange={e=>{pick(Array.from(e.target.files||[]));e.target.value=''}}/>
  </div>
  <div className="montage-clip-list">{plan.clips.map((c,n)=>{const info=media[c.id];const open=selected?.id===c.id;return <div key={c.id} className={'montage-clip'+(open?' open':'')}>
   <div className="montage-clip-row" onClick={()=>onSelect(c.id)}>
    <span className="montage-index">{n+1}</span>
    <div className="montage-thumb">{info?.thumbnail_url?<img src={info.thumbnail_url} alt=""/>:<Film size={16}/>}</div>
    <div className="montage-clip-name"><strong>{info?.title||tr("Клип")}</strong><small>{info?.error?<span className="inline-error">{info.error}</span>:<>{seconds(c.end-c.start)}{c.muted?tr(" · без звука"):''}{c.media_kind==='render'?tr(" · готовый MP4"):c.media_kind==='source'?tr(" · из библиотеки"):''}</>}</small></div>
    <div className="montage-clip-actions" onClick={e=>e.stopPropagation()}>
     <Button size="icon" variant="ghost" aria-label={tr("Выше")} disabled={n===0} onClick={()=>onMove(c.id,-1)}><ArrowUp size={14}/></Button>
     <Button size="icon" variant="ghost" aria-label={tr("Ниже")} disabled={n===plan.clips.length-1} onClick={()=>onMove(c.id,1)}><ArrowDown size={14}/></Button>
     <Button size="icon" variant="ghost" aria-label={tr("Удалить клип")} onClick={()=>onRemove(c.id)}><Trash2 size={14}/></Button>
    </div>
   </div>
   {open&&info&&!info.error&&<ClipEditor clip={c} info={info} voiceCaptions={plan.caption_source==='voice'&&plan.audio.some(a=>a.kind==='voice')} onChange={p=>onChange(c.id,p)} cursor={playhead>=starts[n]&&playhead<=starts[n]+c.end-c.start?c.start+playhead-starts[n]:null}/>}
  </div>})}</div>
  {!plan.clips.length&&<div className="empty-row">{tr("Клипов пока нет. Начните с 3–7 коротких роликов по 10–15 секунд.")}</div>}
 </>;
}

function ClipEditor({clip,info,voiceCaptions,onChange,cursor}:{clip:ClipItem;info:MediaInfo;voiceCaptions:boolean;onChange:(p:Partial<ClipItem>)=>void;cursor:number|null}){
 const max=info.duration||clip.end;
 const setStart=(v:number)=>onChange({start:+clamp(v,0,clip.end-.2).toFixed(2)});
 const setEnd=(v:number)=>onChange({end:+clamp(v,clip.start+.2,max).toFixed(2)});
 return <div className="montage-clip-editor">
  <div className="trim-head"><strong>{tr("Обрезка")}</strong><span>{tr("Длина")} {seconds(clip.end-clip.start)} {tr("из")} {seconds(max)}</span></div>
  <p className="muted small-text trim-hint">{tr("Тяните левый или правый край клипа на таймлайне внизу — плеер покажет кадр, на котором будет обрез.")}</p>
  <div className="form-grid trim-numbers">
   <Field label={tr("Начало, с")}><input type="number" step={.05} min={0} max={clip.end-.2} value={clip.start} onChange={e=>setStart(+e.target.value)}/></Field>
   <Field label={tr("Конец, с")}><input type="number" step={.05} min={clip.start+.2} max={max} value={clip.end} onChange={e=>setEnd(+e.target.value)}/></Field>
  </div>
  <div className="button-row">
   <Button size="sm" disabled={cursor==null} onClick={()=>cursor!=null&&setStart(cursor)}>{tr("Начать с текущего кадра")}</Button>
   <Button size="sm" disabled={cursor==null} onClick={()=>cursor!=null&&setEnd(cursor)}>{tr("Закончить на текущем кадре")}</Button>
  </div>
  <div className="trim-head"><strong>{tr("Звук клипа")}</strong><span>{clip.muted?tr("выключен"):Math.round(clip.volume*100)+'%'}</span></div>
  <div className="volume-row">
   <Button size="icon" variant="ghost" aria-label={clip.muted?tr("Включить звук"):tr("Выключить звук")} onClick={()=>onChange({muted:!clip.muted})}>{clip.muted?<VolumeX size={16}/>:<Volume2 size={16}/>}</Button>
   <input type="range" aria-label={tr("Громкость клипа")} min={0} max={2} step={.05} value={clip.volume} disabled={clip.muted} onChange={e=>onChange({volume:+e.target.value})}/>
  </div>
  {info.has_audio===false&&<p className="muted">{tr("В этом клипе нет звуковой дорожки.")}</p>}
  {voiceCaptions?<p className="muted small-text">{tr("Субтитры сейчас идут по AI-озвучке через весь монтаж. Выключить их для отдельного клипа можно, только если источник — «Речь в клипах» (вкладка «Субтитры»).")}</p>
   :<Toggle label={tr("Субтитры для этого клипа")} description={clip.media_kind==='render'?tr("Готовый MP4 обычно уже содержит субтитры — включайте, только если их нет."):undefined} checked={clip.captions} onChange={v=>onChange({captions:v})}/>}
 </div>;
}

function LibraryPicker({clips,sources,onClose,onAdd}:{clips:Clip[];sources:Source[];onClose:()=>void;onAdd:(items:any[])=>void}){
 const dialog=useRef<HTMLDialogElement>(null);
 useEffect(()=>{dialog.current?.showModal();return()=>dialog.current?.close()},[]);
 const [query,setQuery]=useState(''),[added,setAdded]=useState<string[]>([]);
 const local=new Map(sources.filter(s=>s.media_url).map(s=>[s.id,s]));
 const shown=clips.filter(c=>c.title.toLowerCase().includes(query.toLowerCase())&&(local.has(c.source_id)||c.media_url));
 const add=(c:Clip,kind:'source'|'render')=>{
  const source=local.get(c.source_id);
  if(kind==='source'&&source)onAdd([{kind,id:source.id,start:+c.start.toFixed(2),end:+c.end.toFixed(2),captions:true,info:{title:c.title,duration:source.duration,has_audio:true,media_url:source.media_url,thumbnail_url:c.poster_url}}]);
  else{const d=c.qc?.duration||c.end-c.start;onAdd([{kind:'render',id:c.id,start:0,end:+d.toFixed(2),captions:false,info:{title:c.title,duration:d,has_audio:true,media_url:c.media_url,thumbnail_url:c.poster_url}}])}
  setAdded(a=>[...a,c.id+kind]);
 };
 return <dialog ref={dialog} className="wide" onCancel={e=>{e.preventDefault();onClose()}} onClick={e=>{if(e.target===dialog.current)onClose()}}>
  <div className="modal-title"><h2>{tr("Клипы из библиотеки")}</h2><CloseButton onClick={onClose}/></div>
  <div className="modal-body">
   <p className="muted"><b>{tr("Фрагмент")}</b> {tr("— чистое видео без субтитров, границы потом можно расширить.")} <b>{tr("Готовый MP4")}</b> {tr("— клип ровно как в библиотеке, с его кадрированием и субтитрами.")}</p>
   <input placeholder={tr("Поиск по названию…")} value={query} onChange={e=>setQuery(e.target.value)}/>
   <div className="picker-list">{shown.length?shown.map(c=><div className="picker-row" key={c.id}>
    <div className="montage-thumb">{c.poster_url?<img src={c.poster_url} alt=""/>:<Film size={16}/>}</div>
    <div className="montage-clip-name"><strong>{c.title}</strong><small>{seconds(c.end-c.start)}{c.media_url?tr(" · есть готовый MP4"):''}</small></div>
    <div className="button-row">
     {local.has(c.source_id)&&<Button size="sm" onClick={()=>add(c,'source')}>{added.includes(c.id+'source')?<Check size={13}/>:<Plus size={13}/>}{tr("Фрагмент")}</Button>}
     {c.media_url&&<Button size="sm" onClick={()=>add(c,'render')}>{added.includes(c.id+'render')?<Check size={13}/>:<Plus size={13}/>}{tr("Готовый MP4")}</Button>}
    </div>
   </div>):<div className="empty-row">{tr("Нет клипов с локальным видео. Скачайте исходник и выполните анализ, либо загрузите ролики с компьютера.")}</div>}</div>
   <div className="modal-actions"><Button variant="default" onClick={onClose}>{tr("Готово")}</Button></div>
  </div>
 </dialog>;
}

/* ------------------------------------------------------------ audio */

function AudioPanel({tab,onTab,music,voice,plan,media,setMedia,total,playhead,selected,onSelect,onAdd,onChange,onRemove,onNormalize,onDuck,toast}:{
 tab:AudioItem['kind'];onTab:(kind:AudioItem['kind'])=>void;music:React.ReactNode;voice:React.ReactNode;
 plan:Plan;media:Record<string,MediaInfo>;setMedia:React.Dispatch<React.SetStateAction<Record<string,MediaInfo>>>;
 total:number;playhead:number;selected:string|null;onSelect:(id:string|null)=>void;onAdd:(a:AudioItem)=>void;
 onChange:(id:string,p:Partial<AudioItem>)=>void;onRemove:(id:string)=>void;onNormalize:(v:boolean)=>void;onDuck:(v:boolean)=>void;toast:(t:string,e?:boolean)=>void;
}){
 const input=useRef<HTMLInputElement>(null);
 const panels=useRef<HTMLDivElement>(null);
 const prefix=useId();
 const tabs=[['music',tr("Музыка"),Music],['voice',tr("Озвучка"),Mic],['file',tr("Файлы"),FolderOpen]] as const;
 useEffect(()=>{
  // Generator forms stay mounted; pause only their standalone samples when leaving a tab.
  panels.current?.querySelectorAll<HTMLAudioElement>('[hidden] audio').forEach(audio=>{if(!audio.paused)audio.pause()});
 },[tab]);
 const {confirmed,confirm,uploading,upload}=useUpload(toast);
 const pick=async(files:File[])=>{
  const done=await upload(files);
  const placed=[...plan.audio];
  for(const m of done){
   const at=+clamp(playhead,0,Math.max(0,total-.5)).toFixed(2);
   const duration=+Math.max(.5,Math.min(m.duration,(total||m.duration)-at)).toFixed(2);
   const item:AudioItem={id:uid(),kind:'file',media_id:m.id,at,offset:0,duration,volume:.8,fade_in:0,fade_out:1,lane:freeLane(placed,at,at+duration)};
   placed.push(item);
   setMedia(prev=>({...prev,[item.id]:{title:m.name,duration:m.duration,media_url:m.media_url}}));
   onAdd(item);
  }
 };
 const files=<>
  <p className="muted">{tr("Музыка или озвучка с компьютера. Дорожка ставится в позицию курсора — её можно сдвинуть, обрезать и сделать тише.")}</p>
  <RightsCheck confirmed={confirmed} onChange={confirm}/>
  <div className="montage-add single">
   <button className="montage-add-button" disabled={!confirmed||uploading||!plan.clips.length} onClick={()=>input.current?.click()}>{uploading?<Loader2 size={20} className="spin"/>:<Music size={20}/>}<strong>{uploading?tr("Загружаю…"):tr("Добавить аудиофайл")}</strong><small>{plan.clips.length?tr("MP3, WAV, M4A · начнётся с {0}",[seconds(playhead)]):tr("Сначала добавьте клипы")}</small></button>
   <input ref={input} type="file" multiple accept=".mp3,.wav,.m4a,.aac,.ogg,.flac" hidden onChange={e=>{pick(Array.from(e.target.files||[]));e.target.value=''}}/>
  </div>
 </>;
 const renderTracks=(kind:AudioItem['kind'])=><div className="montage-clip-list">{plan.audio.filter(a=>a.kind===kind).map(a=>{const info=media[a.id];const open=selected===a.id;const fileLength=info?.duration||a.offset+a.duration;
   const maxLength=fileLength-a.offset,minLength=Math.min(MIN_AUDIO_TRIM,a.duration,maxLength);
   const maxOffset=fileLength-minLength,atMax=Math.min(MAX_AUDIO_TIME,Math.max(total,playhead,a.at+a.duration));
   const setOffset=(value:number)=>{const offset=clamp(value,0,maxOffset);onChange(a.id,{offset,duration:Math.min(a.duration,fileLength-offset)})};
   return <div key={a.id} className={'montage-clip'+(open?' open':'')}>
   <div className="montage-clip-row audio-clip-row">
    <button type="button" className="audio-track-toggle" aria-expanded={open} onClick={()=>onSelect(open?null:a.id)}>
    <div className={'montage-thumb audio'+(a.kind==='music'?' ai':a.kind==='voice'?' voice':'')}>{a.kind==='music'?<Sparkles size={16}/>:a.kind==='voice'?<Mic size={16}/>:<Music size={16}/>}</div>
    <div className="montage-clip-name"><strong>{trackLabel(a,info?.title)}</strong><small>{info?.error?<span className="inline-error">{info.error}</span>:tr("с {0} · {1} · {2}%",[seconds(a.at),seconds(a.duration),Math.round(a.volume*100)])}</small></div>
    </button>
    <div className="montage-clip-actions"><Button size="icon" variant="ghost" aria-label={tr("Удалить дорожку")} onClick={()=>onRemove(a.id)}><Trash2 size={14}/></Button></div>
   </div>
   {open&&<div className="montage-clip-editor">
    <label className="range-label">{tr("Начинается на")}<input type="range" min={0} max={atMax} step={.01} value={a.at} onChange={e=>onChange(a.id,{at:+e.target.value})}/><input aria-label={tr("Начинается на")} className="mini-number" type="number" step={.01} min={0} max={MAX_AUDIO_TIME} value={a.at} onChange={e=>onChange(a.id,{at:clamp(+e.target.value,0,MAX_AUDIO_TIME)})}/></label>
    <div className="button-row"><Button size="sm" onClick={()=>onChange(a.id,{at:clamp(roundTime(playhead),0,MAX_AUDIO_TIME)})}>{tr("Поставить на курсор (")}{seconds(playhead)})</Button></div>
    <label className="range-label">{tr("Длина")}<input type="range" min={minLength} max={maxLength} step={.01} value={a.duration} onChange={e=>onChange(a.id,{duration:+e.target.value})}/><input aria-label={tr("Длина")} className="mini-number" type="number" step={.01} min={minLength} max={maxLength} value={roundTime(a.duration)} onChange={e=>onChange(a.id,{duration:clamp(+e.target.value,minLength,maxLength)})}/></label>
    <label className="range-label">{tr("С какого места файла")}<input type="range" min={0} max={maxOffset} step={.01} value={a.offset} onChange={e=>setOffset(+e.target.value)}/><input aria-label={tr("С какого места файла")} className="mini-number" type="number" step={.01} min={0} max={maxOffset} value={roundTime(a.offset)} onChange={e=>setOffset(+e.target.value)}/></label>
    <label className="range-label">{tr("Громкость")}<input type="range" min={0} max={2} step={.05} value={a.volume} onChange={e=>onChange(a.id,{volume:+e.target.value})}/><span className="mini-value">{Math.round(a.volume*100)}%</span></label>
    <div className="form-grid">
     <Field label={tr("Плавное появление, с")}><input type="number" min={0} max={10} step={.5} value={a.fade_in} onChange={e=>onChange(a.id,{fade_in:clamp(+e.target.value,0,10)})}/></Field>
     <Field label={tr("Плавное затухание, с")}><input type="number" min={0} max={10} step={.5} value={a.fade_out} onChange={e=>onChange(a.id,{fade_out:clamp(+e.target.value,0,10)})}/></Field>
    </div>
   </div>}
  </div>})}</div>;
 return <>
  <div className="audio-tabs" role="tablist" aria-label={tr("Звук")} onKeyDown={e=>{
   const index=tabs.findIndex(([kind])=>kind===tab),last=tabs.length-1;
   const next=e.key==='Home'?0:e.key==='End'?last:e.key==='ArrowRight'?(index+1)%tabs.length:e.key==='ArrowLeft'?(index+last)%tabs.length:-1;
   if(next<0)return;
   e.preventDefault();onTab(tabs[next][0]);e.currentTarget.querySelectorAll('button')[next]?.focus();
  }}>
   {tabs.map(([kind,label,Icon])=><button key={kind} type="button" role="tab" id={prefix+'-tab-'+kind} tabIndex={tab===kind?0:-1}
    aria-selected={tab===kind} aria-controls={prefix+'-panel-'+kind} onClick={()=>onTab(kind)}><Icon size={15} strokeWidth={1.65} aria-hidden="true"/>{label}</button>)}
  </div>
  <div ref={panels}>
   {tabs.map(([kind])=><section key={kind} className="audio-tab-panel" role="tabpanel" id={prefix+'-panel-'+kind} aria-labelledby={prefix+'-tab-'+kind} hidden={tab!==kind}>
    {renderTracks(kind)}
    {kind==='music'?music:kind==='voice'?voice:files}
   </section>)}
  </div>
  <details className="audio-mix">
   <summary>{tr("Громкость")}</summary>
   {plan.audio.some(a=>a.kind==='voice')&&<Toggle label={tr("Приглушать музыку под голосом")} description={tr("Пока звучит AI-озвучка, музыка и добавленные аудиофайлы становятся тише, чтобы голос было хорошо слышно.")} checked={plan.duck!==false} onChange={onDuck}/>}
   <Toggle label={tr("Выровнять громкость для соцсетей")} description={tr("Итоговый звук приводится к −14 LUFS, как рекомендуют YouTube, Instagram и TikTok.")} checked={plan.normalize} onChange={onNormalize}/>
  </details>
 </>;
}

/* ------------------------------------------------------------ subtitles */

function SubtitlesPanel({plan,media,templates,style,needWords,needVoice,voiceWords,onSource,onVoiceEdit,wordsFor,recognizing,wordsJob,busy,onRecognize,onLanguage,onEdit,starts,playhead,onSeek,motionWords,backdrop}:{motionWords:Word[];backdrop?:string|null;starts:number[];playhead:number;onSeek:(t:number)=>void;plan:Plan;media:Record<string,MediaInfo>;templates:Template[];style:(p:Partial<Style>)=>void;needWords:ClipItem[];needVoice:boolean;voiceWords:Record<string,Word[]|null>;onSource:(v:'clips'|'voice')=>void;onVoiceEdit:(id:string,w:Word[]|null)=>void;wordsFor:(c:ClipItem)=>Word[]|null;recognizing:boolean;wordsJob?:Job;busy:boolean;onRecognize:()=>void;onLanguage:(v:string)=>void;onEdit:(id:string,w:Word[]|null)=>void}){
 const s=plan.subtitles;
 const preview=(t:Template)=>`/api/montage/caption-preview?crop=true&format=${encodeURIComponent(plan.format)}&style=${encodeURIComponent(JSON.stringify({template:t.id,...t.defaults,enabled:true}))}`;
 const custom=`/api/montage/caption-preview?crop=true&format=${encodeURIComponent(plan.format)}&style=${encodeURIComponent(JSON.stringify(s))}`;
 const captioned=plan.clips.filter(c=>c.captions);
 const voices=plan.audio.filter(a=>a.kind==='voice');
 const fromVoice=plan.caption_source==='voice'&&voices.length>0;
 // VoxCPM2 returns no word timings: its caption words always come from Whisper.
 const local=voices.some(v=>isLocalVoice(v.label));
 const per=s.template==='single'?1:s.words;
 const silent=plan.clips.length>0&&plan.clips.every(c=>c.muted||c.volume===0||media[c.id]?.has_audio===false);
 return <>
  <h2>{tr("Субтитры")}</h2>
  <Toggle label={tr("Добавить субтитры в видео")} description={tr("Текст распознаётся из речи прямо на этом компьютере (Whisper), без отправки в интернет.")} checked={s.enabled} onChange={v=>style({enabled:v})}/>
   {s.enabled&&voices.length>0&&<Field label={tr("Источник субтитров")} hint={!fromVoice?tr("Текст распознаётся из речи в самих клипах."):voices.every(v=>voiceWords[v.media_id]!=null)?(local?tr("Слова локальной озвучки распознал Whisper. Проверьте текст ниже."):tr("Субтитры совпадают с текстом озвучки слово в слово и идут точно по голосу ElevenLabs.")):local?tr("У локальной озвучки нет разметки слов: Whisper распознает её на этом компьютере."):tr("Для этой озвучки нет разметки ElevenLabs — текст распознается Whisper при создании видео или по кнопке «Распознать речь».")}><Select value={fromVoice?'voice':'clips'} onChange={e=>onSource(e.target.value as 'clips'|'voice')}><option value="voice">{tr("AI-озвучка")}</option><option value="clips">{tr("Речь в клипах (Whisper)")}</option></Select></Field>}
   {s.enabled&&voices.length>0&&!fromVoice&&silent&&<div className="notice-box"><AlertCircle size={15}/><span>{tr("Звук у всех клипов выключен — речи в них не будет слышно. Выберите источник «AI-озвучка», чтобы субтитры шли по голосу.")}</span></div>}
  {s.enabled&&<div className="segmented caption-mode" role="tablist" aria-label={tr("Вид субтитров")}>
   <button type="button" role="tab" aria-selected={s.mode!=='motion'} className={s.mode!=='motion'?'chosen':''} onClick={()=>style({mode:'classic'})}>{tr("Классические")}</button>
   <button type="button" role="tab" aria-selected={s.mode==='motion'} className={s.mode==='motion'?'chosen':''} onClick={()=>style({mode:'motion',motion:{...DEFAULT_MOTION,...(s.motion||{})}})}><Sparkles size={13}/>Motion 3D</button>
  </div>}
  {s.enabled&&s.mode==='motion'&&<React.Suspense fallback={<div className="skeleton block"/>}><MotionPanel value={{...DEFAULT_MOTION,...(s.motion||{})}} onChange={v=>style({motion:v})} words={motionWords} backdrop={backdrop}/></React.Suspense>}
  {s.enabled&&<>
   {s.mode!=='motion'&&<>
   <div className="template-grid">{templates.map(t=><button key={t.id} className={'template-card'+(s.template===t.id?' chosen':'')} onClick={()=>style({...t.defaults,template:t.id})}>
    <span className="template-sample"><img src={preview(t)} alt="" loading="lazy"/></span><strong>{t.label}</strong><small>{t.hint}</small>{s.template===t.id&&<Check size={15}/>}
   </button>)}</div>
   <h3 className="montage-subhead">{tr("Настроить стиль")}</h3>
   <div className="template-result"><img src={custom} alt={tr("Так будут выглядеть субтитры")}/></div>
   <div className="form-grid">
    <Field label={tr("Цвет текста")}><input type="color" value={s.color} onChange={e=>style({color:e.target.value.toUpperCase()})}/></Field>
    {s.template!=='clean'&&<Field label={ACCENT_LABEL()[s.template]||tr("Цвет акцента")}><input type="color" value={s.accent} onChange={e=>style({accent:e.target.value.toUpperCase()})}/></Field>}
   </div>
   <label className="range-label">{tr("Размер")}<input type="range" min={30} max={160} step={2} value={s.size} onChange={e=>style({size:+e.target.value})}/><span className="mini-value">{s.size}</span></label>
   <label className="range-label">{tr("Положение")}<input type="range" min={.1} max={.9} step={.01} value={s.position} onChange={e=>style({position:+e.target.value})}/><span className="mini-value">{s.position<.35?tr("вверху"):s.position>.65?tr("внизу"):tr("по центру")}</span></label>
   <label className="range-label">{tr("Обводка")}<input type="range" min={0} max={14} step={1} value={s.outline} onChange={e=>style({outline:+e.target.value})}/><span className="mini-value">{s.outline||tr("нет")}</span></label>
   {s.template!=='single'&&<label className="range-label">{tr("Слов на экране")}<input type="range" min={1} max={6} step={1} value={s.words} onChange={e=>style({words:+e.target.value})}/><span className="mini-value">{s.words}</span></label>}
   <Toggle label={tr("ЗАГЛАВНЫЕ БУКВЫ")} checked={s.uppercase} onChange={v=>style({uppercase:v})}/>
   </>}

   <h3 className="montage-subhead">{tr("Текст субтитров")}</h3>
   {!fromVoice&&<div className="form-grid"><Field label={tr("Язык речи")}><Select value={plan.language} onChange={e=>onLanguage(e.target.value)}><option value="auto">{tr("Определить автоматически")}</option><option value="ru">{tr("Русский")}</option><option value="en">English</option></Select></Field></div>}
   {fromVoice&&<div className="caption-clips">{voices.map(v=>{const original=voiceWords[v.media_id];const edited=!!plan.voice_edits?.[v.media_id];const words=plan.voice_edits?.[v.media_id]??original;const inside=(words||[]).filter(w=>w.start>=v.offset-.025&&w.start<v.offset+v.duration);return <details key={v.id} className="caption-word-editor" open={voices.length===1||undefined}>
    <summary>{trackLabel(v)} <small>{words==null?tr("текст ещё не получен"):tr("{0} слов{1}",[inside.length,edited?tr(" · исправлено"):''])}</small></summary>
    {words==null&&!isLocalVoice(v.label)&&<p className="muted small-text">{tr("Для этой озвучки нет разметки ElevenLabs — текст распознается Whisper при создании видео или по кнопке «Распознать речь».")}</p>}
    {inside.length>0&&<><PhraseEditor words={words!} inside={inside} base={v.at-v.offset} per={per} playhead={playhead} onSeek={onSeek} onChange={w=>onVoiceEdit(v.media_id,w)}/>
     {edited&&<Button size="sm" onClick={()=>onVoiceEdit(v.media_id,null)}>{tr("Вернуть текст озвучки")}</Button>}</>}
   </details>})}</div>}
   {fromVoice&&recognizing&&<div className="montage-result"><strong><Loader2 size={14} className="spin"/> {wordsJob?.stage||tr("Распознаю речь…")}</strong><div className="progress"><i style={{width:Math.max(4,wordsJob?.progress||0)+'%'}}/></div></div>}
   {fromVoice&&needVoice&&!recognizing&&<Button disabled={busy} onClick={onRecognize}><Subtitles size={15}/>{tr("Распознать речь")}</Button>}
   {!fromVoice&&<>{recognizing?<div className="montage-result"><strong><Loader2 size={14} className="spin"/> {wordsJob?.stage||tr("Распознаю речь…")}</strong><div className="progress"><i style={{width:Math.max(4,wordsJob?.progress||0)+'%'}}/></div></div>
    :needWords.length?<div className="notice-box"><span>{tr("Текст ещё не распознан для")} {needWords.length} {needWords.length===1?tr("клипа"):tr("клипов")}{tr(". Распознайте сейчас, чтобы проверить и исправить слова, — или это произойдёт автоматически при создании видео.")}</span></div>:null}
   {!recognizing&&needWords.length>0&&<Button disabled={busy} onClick={onRecognize}><Subtitles size={15}/>{tr("Распознать речь")}</Button>}
   <div className="caption-clips">{captioned.map((c,n)=>{const words=wordsFor(c);const inside=(words||[]).filter(w=>w.start>=c.start-.03&&w.end<=c.end+.03);const edited=!!plan.caption_edits[c.id];return <details key={c.id} className="caption-word-editor">
    <summary>{plan.clips.indexOf(c)+1}. {media[c.id]?.title||tr("Клип")} <small>{words==null?tr("не распознан"):inside.length?tr("{0} слов{1}",[inside.length,edited?tr(" · исправлено"):'']):tr("речи нет")}</small></summary>
    {words!=null&&inside.length>0&&<><PhraseEditor words={words} inside={inside} base={(starts[plan.clips.indexOf(c)]||0)-c.start} per={per} playhead={playhead} onSeek={onSeek} onChange={w=>onEdit(c.id,w)}/>
     {edited&&<Button size="sm" onClick={()=>onEdit(c.id,null)}>{tr("Вернуть распознанный текст")}</Button>}</>}
   </details>})}</div></>}
   {fromVoice&&recognizing&&<div className="montage-result"><strong><Loader2 size={14} className="spin"/> {wordsJob?.stage||tr("Распознаю речь…")}</strong><div className="progress"><i style={{width:Math.max(4,wordsJob?.progress||0)+'%'}}/></div></div>}
  </>}
 </>;
}

/* ------------------------------------------------------------ format */

/** One option of a toolbar select: the trigger shows the short text, the open list the full name and a hint. */
function ToolOption({short,full,detail,icon:Icon}:{short:string;full?:string;detail?:string;icon?:React.ComponentType<{size?:number;'aria-hidden'?:boolean}>}){
 return <span className="tool-opt">{Icon&&<Icon size={15} aria-hidden/>}<span className="tool-text"><span className="tool-short">{short}</span>{full&&<span className="tool-full">{full}</span>}{detail&&<small>{detail}</small>}</span></span>;
}

/* Format, fit, frame rate and quality: a row above the preview, like the player row below it. */
function PreviewToolbar({plan,onChange}:{plan:Plan;onChange:(p:Partial<Plan>)=>void}){
 const labels=FORMAT_LABEL();
 const formats=[
  {id:'9:16',icon:Smartphone,detail:'1080×1920 · Reels, Shorts, TikTok'},
  {id:'16:9',icon:Monitor,detail:tr("1920×1080 · YouTube, презентации")},
  {id:'1:1',icon:Square,detail:VIDEO_SIZES['1:1'].join('×')},
  {id:'4:5',icon:RectangleVertical,detail:VIDEO_SIZES['4:5'].join('×')},
 ] as const;
 const fits=[['blur',tr("Размытый фон"),tr("Клип целиком, по краям — его размытая копия. Подходит почти всегда.")],['fill',tr("Заполнить кадр"),tr("Клип увеличивается и обрезается по краям, без полос.")],['fit',tr("Целиком с полями"),tr("Клип целиком, по краям чёрные полосы.")]] as const;
 const rates=[[30,tr("30 кадров/с — стандарт")],[60,tr("60 кадров/с — очень плавно")]] as const;
 const qualities=[[18,tr("Высокое"),tr("Высокое (файл больше)")],[20,tr("Стандартное"),tr("Стандартное")],[23,tr("Компактное"),tr("Компактное (файл меньше)")]] as const;
 const fit=fits.find(([id])=>id===plan.fit)??fits[0],quality=qualities.find(([v])=>v===plan.quality)??qualities[1];
 return <div className="montage-toolbar" role="group" aria-label={tr("Параметры видео")}>
  <Select className="montage-tool tool-format" title={tr("Формат видео")} aria-label={plan.format+' · '+tr("Формат видео")} value={plan.format} onChange={e=>onChange({format:e.target.value as VideoAspect})}>
   {formats.map(f=><option key={f.id} value={f.id}><ToolOption short={f.id} full={labels[f.id]} detail={f.detail} icon={f.icon}/></option>)}
  </Select>
  <Select className="montage-tool tool-fit" title={tr("Если форма клипа другая")+': '+fit[1]} aria-label={fit[1]+' · '+tr("Если форма клипа другая")} value={plan.fit} onChange={e=>onChange({fit:e.target.value as Plan['fit']})}>
   {fits.map(([id,label,detail])=><option key={id} value={id}><ToolOption short={label} detail={detail}/></option>)}
  </Select>
  <Select className="montage-tool tool-fps" title={tr("Частота кадров")} aria-label={plan.fps+' fps · '+tr("Частота кадров")} value={plan.fps} onChange={e=>onChange({fps:+e.target.value as 30|60})}>
   {rates.map(([v,full])=><option key={v} value={v}><ToolOption short={v+' fps'} full={full}/></option>)}
  </Select>
  <Select className="montage-tool tool-quality" title={tr("Качество")+': '+quality[1]} aria-label={quality[1]+' · '+tr("Качество")} value={plan.quality} onChange={e=>onChange({quality:+e.target.value})}>
   {qualities.map(([v,short,full])=><option key={v} value={v}><ToolOption short={short} full={short===full?undefined:full} icon={Gauge}/></option>)}
  </Select>
 </div>;
}

/* ------------------------------------------------------------ timeline */

type TimelineProps={plan:Plan;media:Record<string,MediaInfo>;total:number;starts:number[];playhead:number;selected:string|null;selectedAudio:string|null;onSeek:(t:number)=>void;onSelectClip:(id:string)=>void;onSelectAudio:(id:string)=>void;onReorder:(from:number,to:number)=>void;onTrim:(id:string,patch:{start?:number;end?:number})=>void;onMoveAudio:(id:string,at:number,lane:number)=>void;onTrimAudio:(id:string,patch:AudioTiming)=>void;onAddLane:()=>void;onRemoveLane:(lane:number)=>void};
type TrimDrag={n:number;edge:'start'|'end';span:number;starts:number[];lens:number[]};
type AudioEdge='start'|'end';
type AudioTiming=Pick<AudioItem,'at'|'offset'|'duration'>;
type AudioDrag=AudioTiming&{id:string;lane:number;span:number;edge?:AudioEdge};
const RULER_STEPS=[1,2,5,10,15,30,60,120,300,600,1200,1800,3600];

function trimAudio(a:AudioItem,edge:AudioEdge,delta:number,fileLength:number):AudioTiming{
 const length=Math.min(a.duration,fileLength-a.offset);
 const min=Math.min(length,MIN_AUDIO_TRIM);
 if(edge==='end')return {at:a.at,offset:a.offset,duration:clamp(length+roundTime(delta),min,fileLength-a.offset)};
 const shift=clamp(roundTime(delta),-Math.min(a.at,a.offset),Math.min(length-min,MAX_AUDIO_TIME-a.at));
 return {at:a.at+shift,offset:a.offset+shift,duration:length-shift};
}

function Timeline({plan,media,total,starts,playhead,selected,selectedAudio,onSeek,onSelectClip,onSelectAudio,onReorder,onTrim,onMoveAudio,onTrimAudio,onAddLane,onRemoveLane}:TimelineProps){
 const body=useRef<HTMLDivElement>(null);
 const audioCleanup=useRef<(()=>void)|null>(null);
 const [drag,setDrag]=useState<number|null>(null),[over,setOver]=useState<number|null>(null);
 const [trim,setTrim]=useState<TrimDrag|null>(null),[audioDrag,setAudioDrag]=useState<AudioDrag|null>(null);
 useEffect(()=>()=>audioCleanup.current?.(),[]);
 if(!plan.clips.length&&!plan.audio.length)return null;
 const lanes=laneCount(plan);
 const liveSpan=Math.max(total,plan.audio.reduce((n,a)=>Math.max(n,a.at+a.duration),0),.1);
 // While dragging, the scale is frozen so the block under the pointer does not jump.
 const span=trim?.span??audioDrag?.span??liveSpan;
 const pct=(t:number)=>`${t/span*100}%`;
 const width=()=>body.current?.getBoundingClientRect().width||1;
 const seekAt=(e:React.MouseEvent)=>{const box=body.current?.getBoundingClientRect();if(!box)return;onSeek(clamp((e.clientX-box.left)/box.width,0,1)*span)};
 const step=RULER_STEPS.find(s=>s>=span/10)??3600;
 const ticks=Array.from({length:Math.ceil(span/step)},(_,i)=>i*step);
 const rows=`18px ${plan.clips.length?46:18}px repeat(${lanes},32px)`;

 const startTrim=(e:React.PointerEvent,n:number,edge:'start'|'end')=>{
  e.preventDefault();e.stopPropagation();
  const c=plan.clips[n],max=media[c.id]?.duration||c.end,x0=e.clientX,w=width(),frozen=liveSpan;
  setTrim({n,edge,span:frozen,starts:[...starts],lens:plan.clips.map(x=>x.end-x.start)});onSelectClip(c.id);
  let moved=false;
  const moveTo=(ev:PointerEvent)=>{
   // A click on the edge is not a trim: start only after a real drag.
   if(!moved&&Math.abs(ev.clientX-x0)<3)return;
   moved=true;
   const dt=(ev.clientX-x0)/w*frozen;
   if(edge==='start')onTrim(c.id,{start:+clamp(c.start+dt,0,c.end-.2).toFixed(2)});
   else onTrim(c.id,{end:+clamp(c.end+dt,c.start+.2,max).toFixed(2)});
  };
  const done=()=>{window.removeEventListener('pointermove',moveTo);window.removeEventListener('pointerup',done);setTrim(null)};
  window.addEventListener('pointermove',moveTo);window.addEventListener('pointerup',done);
 };
 const startAudioDrag=(e:React.PointerEvent,a:AudioItem,edge?:AudioEdge)=>{
  const surface=body.current;
  if(!surface||!e.isPrimary||e.button!==0)return;
  e.preventDefault();
  e.stopPropagation();
  (e.currentTarget as HTMLElement).focus({preventScroll:true});   // the selected sound takes the keyboard (Backspace deletes it)
  audioCleanup.current?.();
  surface.setPointerCapture(e.pointerId);
  const x0=e.clientX,y0=e.clientY,w=width(),frozen=liveSpan;
  const fileLength=media[a.id]?.duration??a.offset+a.duration;
  const laneRows=[...surface.querySelectorAll<HTMLElement>('.timeline-track.audio')].map(el=>el.getBoundingClientRect());
  let state:AudioDrag|null=null;
  const moveTo=(ev:PointerEvent)=>{
   if(ev.pointerId!==e.pointerId||(!state&&Math.abs(ev.clientX-x0)<3&&(edge||Math.abs(ev.clientY-y0)<4)))return;
   const delta=(ev.clientX-x0)/w*frozen;
   let lane=laneOf(a);
   if(!edge){
    const row=laneRows.findIndex(r=>ev.clientY<=r.bottom);
    lane=row<0?Math.min(lanes,MAX_LANES-1):row;
   }
   const timing=edge?trimAudio(a,edge,delta,fileLength):{at:clamp(roundTime(a.at+delta),0,MAX_AUDIO_TIME),offset:a.offset,duration:a.duration};
   state={...timing,id:a.id,lane,span:frozen,edge};setAudioDrag(state);
  };
  const cleanup=()=>{
   surface.removeEventListener('pointermove',moveTo);
   surface.removeEventListener('pointerup',done);
   surface.removeEventListener('pointercancel',done);
   surface.removeEventListener('lostpointercapture',done);
   if(surface.hasPointerCapture(e.pointerId))surface.releasePointerCapture(e.pointerId);
   audioCleanup.current=null;
  };
  const done=(ev:PointerEvent)=>{
   if(ev.pointerId!==e.pointerId)return;
   cleanup();setAudioDrag(null);
   if(ev.type!=='pointerup')return;
   onSelectAudio(a.id);
   if(!state)return;
   if(edge){const {at,offset,duration}=state;onTrimAudio(a.id,{at,offset,duration})}
   else onMoveAudio(a.id,state.at,state.lane);
  };
  audioCleanup.current=cleanup;
  surface.addEventListener('pointermove',moveTo);
  surface.addEventListener('pointerup',done);
  surface.addEventListener('pointercancel',done);
  surface.addEventListener('lostpointercapture',done);
 };
 const adjustAudio=(e:React.KeyboardEvent,a:AudioItem,edge?:AudioEdge)=>{
  const moves:Record<string,number>={ArrowLeft:-1,ArrowRight:1};
  const direction=moves[e.key];
  const laneDelta=e.key==='ArrowUp'?-1:e.key==='ArrowDown'?1:0;
  if(!direction&&(edge||!laneDelta))return;
  e.preventDefault();onSelectAudio(a.id);
  const delta=(direction||0)*(e.shiftKey?1:.1);
  if(edge)onTrimAudio(a.id,trimAudio(a,edge,delta,media[a.id]?.duration??a.offset+a.duration));
  else onMoveAudio(a.id,clamp(roundTime(a.at+delta),0,MAX_AUDIO_TIME),clamp(laneOf(a)+laneDelta,0,MAX_LANES-1));
 };
 // Clip blocks: during a trim, the other clips keep their places (they close the gap on release).
 const clipBox=(n:number)=>{
  const c=plan.clips[n],len=c.end-c.start;
  if(!trim)return {left:starts[n],width:len};
  if(n!==trim.n)return {left:trim.starts[n],width:len};
  // Left edge follows the pointer, right edge stays (and the other way round for the end handle).
  return trim.edge==='start'?{left:trim.starts[n]+trim.lens[n]-len,width:len}:{left:trim.starts[n],width:len};
 };

 return <div className="montage-timeline">
  <div className="timeline-labels-col" style={{gridTemplateRows:rows}}>
   <span/><span><Film size={13}/>{tr("Видео")}</span>
   {Array.from({length:lanes},(_,l)=>{const empty=!plan.audio.some(a=>laneOf(a)===l);return <span key={l} className="lane-label"><Music size={13}/>{tr("Звук {0}",[l+1])}{empty&&lanes>1&&<button className="lane-remove" aria-label={tr("Удалить пустую дорожку {0}",[l+1])} onClick={()=>onRemoveLane(l)}><X size={12}/></button>}</span>})}
  </div>
  <div className="timeline-body" ref={body} style={{gridTemplateRows:rows}}>
   <div className="timeline-ruler" onClick={seekAt}>{ticks.map(t=><span key={t} style={{left:pct(t)}}>{time(t)}</span>)}</div>
   <div className="timeline-track">{plan.clips.map((c,n)=>{const info=media[c.id];const box=clipBox(n);const active=selected===c.id;return <div key={c.id} role="button" tabIndex={0} draggable={!trim}
     className={'track-block video'+(active?' selected':'')+(over===n&&drag!==null&&drag!==n?' drop':'')+(trim?.n===n?' trimming':'')} style={{left:pct(box.left),width:pct(box.width)}}
     onClick={e=>{if(trim)return;e.currentTarget.focus({preventScroll:true});onSelectClip(c.id);seekAt(e)}} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();onSelectClip(c.id)}}}
     onDragStart={e=>{if(trim){e.preventDefault();return}setDrag(n)}} onDragOver={e=>{e.preventDefault();setOver(n)}} onDragEnd={()=>{setDrag(null);setOver(null)}} onDrop={e=>{e.preventDefault();if(drag!==null&&drag!==n)onReorder(drag,n);setDrag(null);setOver(null)}}
     title={`${info?.title||tr("Клип")} · ${seconds(c.end-c.start)}`}>
     {info?.thumbnail_url&&<img src={info.thumbnail_url} alt="" draggable={false}/>}<span>{n+1}. {info?.title||tr("Клип")}</span>
     <i className="trim-handle start" role="slider" aria-label={tr("Начало клипа {0}",[n+1])} aria-valuenow={c.start} onPointerDown={e=>startTrim(e,n,'start')} onDragStart={e=>e.preventDefault()}/>
     <i className="trim-handle end" role="slider" aria-label={tr("Конец клипа {0}",[n+1])} aria-valuenow={c.end} onPointerDown={e=>startTrim(e,n,'end')} onDragStart={e=>e.preventDefault()}/>
     {trim?.n===n&&<b className="trim-readout">{seconds(c.end-c.start)}</b>}
    </div>})}</div>
   {Array.from({length:lanes},(_,l)=><div key={l} className="timeline-track audio" onClick={e=>{if(e.target===e.currentTarget)seekAt(e)}}>
    {plan.audio.map(a=>{
     const preview=audioDrag?.id===a.id?audioDrag:null;
     const lane=preview?Math.min(preview.lane,lanes-1):laneOf(a);if(lane!==l)return null;
     const {at,duration}=preview??a,label=trackLabel(a,media[a.id]?.title);
     return <div key={a.id} className={'track-block sound'+(a.kind==='music'?' ai':a.kind==='voice'?' voice':'')+(selectedAudio===a.id?' selected':'')+(preview?(preview.edge?' trimming':' moving'):'')}
      style={{left:pct(Math.min(at,span)),width:pct(Math.max(0,Math.min(duration,span-at)))}}>
      <button type="button" className="sound-body" onPointerDown={e=>startAudioDrag(e,a)} onKeyDown={e=>adjustAudio(e,a)} onClick={()=>onSelectAudio(a.id)} title={label}>
       {a.kind==='music'?<Sparkles size={12}/>:a.kind==='voice'?<Mic size={12}/>:<AudioLines size={12}/>}<span>{label} · {Math.round(a.volume*100)}%</span>
      </button>
      {(['start','end'] as const).map(edge=><button key={edge} type="button" className={'trim-handle '+edge}
       aria-label={(edge==='start'?tr("Начало аудио"):tr("Конец аудио"))+' · '+label}
       onPointerDown={e=>startAudioDrag(e,a,edge)} onKeyDown={e=>adjustAudio(e,a,edge)} onClick={()=>onSelectAudio(a.id)}/>)}
      {preview?.edge&&<b className="trim-readout">{seconds(duration)}</b>}
     </div>})}
    {l===0&&!plan.audio.length&&<span className="track-hint">{tr("Музыка и звуки появятся здесь")}</span>}
   </div>)}
   <i className="timeline-playhead" style={{left:pct(Math.min(playhead,span))}}/>
  </div>
  <div className="timeline-foot"><Button size="sm" variant="ghost" disabled={lanes>=MAX_LANES} onClick={onAddLane}><Plus size={14}/>{tr("Дорожка")}</Button><small>{tr("Перетащите аудио, чтобы переместить его. Потяните за края аудио или видео, чтобы обрезать.")}</small></div>
 </div>;
}

/* ------------------------------------------------------------ AI music */

type MusicOptions={styles:{id:string;label:string}[];tempos:{id:string;label:string}[];key_connected:boolean;requests_left:number;seconds_left:number;model:string;terms_url:string};

function MusicGenerator({total,job,variants,current,busy,onGenerate,onUse}:{total:number;job?:Job;variants:Variant[];current?:AudioItem;busy:boolean;onGenerate:(b:{style:string;tempo:string;notes:string;consent:true})=>Promise<boolean>;onUse:(v:Variant)=>void}){
 const [options,setOptions]=useState<MusicOptions|null>(null),[style,setStyle]=useState(''),[tempo,setTempo]=useState('auto'),[notes,setNotes]=useState(''),[consent,setConsent]=useState(true);
 const running=!!job&&['Queued','Running','Paused'].includes(job.status);
 const refresh=()=>api('/montage/music-options').then(setOptions).catch(()=>{});
 useEffect(()=>{refresh()},[running]);
 const custom=style==='custom';
 const ready=!!options?.key_connected&&!!style&&(!custom||notes.trim().length>=5)&&consent&&total>=3&&!running&&!busy;
 const generate=async()=>{if(!ready)return;await onGenerate({style,tempo,notes,consent:true})};
 const currentVariant=current&&variants.find(v=>v.id===current.media_id);
 const shortBy=current?total-current.duration:0;
 return <section className="ai-music">
  <div className="ai-music-head"><Sparkles size={18}/><div><h2>{tr("AI-музыка под весь монтаж")}</h2><small>ElevenLabs · {options?.model||'Eleven Music'}</small></div></div>
  <p className="muted">{tr("Выберите жанр — ElevenLabs сочинит инструментальную дорожку ровно на длину монтажа:")} <b>{time(total)}</b>{tr(". Она ляжет фоном под звук клипов.")}</p>
  {options&&!options.key_connected&&<div className="notice-box"><AlertCircle size={15}/><span>{tr("Ключ ElevenLabs не найден. Добавьте его в")} <a className="inline-link" href="/?settings=voice#settings">{tr("Настройки → Озвучка")}</a>.</span></div>}
  <div className="form-grid music-choice">
   <Field label={tr("Жанр")}><Select value={style} disabled={running||!options} onChange={e=>setStyle(e.target.value)}><option value="" disabled>{tr("Выберите жанр…")}</option>{(options?.styles||[]).map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</Select></Field>
   <Field label={tr("Темп")}><Select value={tempo} disabled={running||!options} onChange={e=>setTempo(e.target.value)}>{(options?.tempos||[]).map(t=><option key={t.id} value={t.id}>{t.label}</option>)}</Select></Field>
  </div>
  <Field label={custom?tr("Опишите музыку"):tr("Пожелания (необязательно)")} hint={tr("Например: «как в мультфильмах Pixar, с колокольчиками» или «тяжёлые барабаны, без электрогитар». Можно по-русски.")}>
   <textarea rows={2} maxLength={400} value={notes} disabled={running} placeholder={custom?tr("Какую музыку вы хотите услышать?"):tr("Инструменты, настроение, на что похоже…")} onChange={e=>setNotes(e.target.value)}/>
  </Field>
  {running?<div className="montage-result"><strong><Loader2 size={14} className="spin"/> {job!.status==='Queued'?tr("В очереди…"):job!.status==='Paused'?tr("На паузе"):tr("ElevenLabs сочиняет музыку…")}</strong><small>{tr("Обычно 20–90 секунд. Можно продолжать монтаж — дорожка появится сама.")}</small><div className="progress"><i style={{width:Math.max(6,job!.progress)+'%'}}/></div></div>
   :<>
    <label className="check-row"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>{tr("Разрешаю отправить описание в ElevenLabs и потратить кредиты тарифа (1 запрос,")} {Math.ceil(total)} {tr("с музыки).")}</label>
    <Button variant="default" disabled={!ready} onClick={generate}><Sparkles size={15}/>{current?tr("Сгенерировать новый вариант"):tr("Сгенерировать музыку")}</Button>
    <p className="muted ai-music-meta">{total<3?tr("Добавьте клипы: музыке нужно от 3 секунд. "):''}{!style?tr("Сначала выберите жанр. "):''}{options?tr("Остаток лимита: {0} запросов, {1} мин музыки. ",[options.requests_left,Math.floor(options.seconds_left/60)]):''}{current?tr("Новый вариант заменит текущую AI-музыку, прошлые останутся ниже."):''}</p>
   </>}
  {current&&shortBy>.5&&<div className="notice-box"><AlertCircle size={15}/><span>{tr("Монтаж стал длиннее музыки на")} {seconds(shortBy)} {tr("— сгенерируйте новый вариант, чтобы музыка шла до конца.")}</span></div>}
  {variants.length>0&&<details className="ai-variants" open={variants.length>1}>
   <summary>{tr("Варианты музыки ·")} {variants.length}</summary>
   {variants.map(v=><div className="ai-variant" key={v.job_id}>
    <div className="montage-clip-name"><strong>{v.label}</strong><small>{seconds(v.duration)} · {new Date(v.created_at*1000).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'})}</small></div>
    <audio controls preload="none" src={v.media_url}/>
    {currentVariant?.job_id===v.job_id?<span className="badge positive"><Check size={11}/>{tr("В монтаже")}</span>:<Button size="sm" onClick={()=>onUse(v)}>{tr("Использовать")}</Button>}
   </div>)}
  </details>}
  <p className="muted small-text">{tr("Создаётся самостоятельная композиция по описанию. Использование — по")} <a className="inline-link" href={options?.terms_url||'https://elevenlabs.io/music-terms'} target="_blank" rel="noreferrer">{tr("условиям вашего тарифа Eleven Music")}</a>.</p>
 </section>;
}

/* ------------------------------------------------------------ AI voiceover */

type VoiceBody={text:string;voice_id:string;voice_name:string;model_id:string;speed:number;stability:number;similarity:number;style:number;speaker_boost:boolean;fresh:boolean;consent:true};
type VoiceProvider='elevenlabs'|'voxcpm';
const PROVIDER_KEY='factory-voice-provider';
type VoiceRequest={provider:'elevenlabs';body:VoiceBody}|{provider:'voxcpm';text:string;source:VoxCPMSource};
type VoiceResult={media:MediaInfo&{id:string};label:string;words:Word[]|null};
type Tuning={model:string;speed:number;stability:number;similarity:number;style:number;speaker_boost:boolean};
const TUNING_DEFAULT:Tuning={model:'',speed:1,stability:.5,similarity:.75,style:0,speaker_boost:true};
const TUNING_KEY='factory-voice-tuning';
const readTuning=():Tuning=>{try{return {...TUNING_DEFAULT,...JSON.parse(localStorage.getItem(TUNING_KEY)||'{}')}}catch{return TUNING_DEFAULT}};
// Delivery tags for Eleven v3 and newer: the label is what the user reads, the tag is what the model gets.
const VOICE_TAG_LABEL=():Record<string,string>=>({excited:tr("воодушевлённо"),happy:tr("радостно"),calm:tr("спокойно"),serious:tr("серьёзно"),sad:tr("грустно"),angry:tr("сердито"),dramatic:tr("драматично"),curious:tr("с интересом"),sarcastic:tr("с сарказмом"),whispers:tr("шёпотом"),shouts:tr("громко"),laughs:tr("смех"),sighs:tr("вздох")});
const VOICE_MODELS=[{id:'eleven_v4',name:'Eleven v4'},{id:'eleven_v3',name:'Eleven v3'},{id:'eleven_multilingual_v2',name:'Eleven Multilingual v2'},{id:'eleven_flash_v2_5',name:'Eleven Flash v2.5'}];
const supportsTags=(model:string)=>/^eleven_v([3-9]|\d\d)/.test(model);
const spokenText=(text:string)=>text.replace(/\[[^\[\]\n]{1,60}\]|<[^<>\n]{1,80}>/g,' ').replace(/\s+/g,' ').trim();
const two=(n:number)=>n.toFixed(2).replace('.',',');
const MAX_VOICE_TEXT_LENGTH=5000;
function VoiceoverGenerator({current,mediaUrl,busy,previousText,draftRef,active,provider,onProvider,reference,onReference,generatingLocal,error,onClearError,onGenerate,takes}:{
 current?:AudioItem;mediaUrl?:string|null;busy:boolean;previousText?:string;
 draftRef:React.RefObject<string|null>;active:boolean;provider:VoiceProvider;onProvider:(value:VoiceProvider)=>void;
 reference:VoiceReference|null;onReference:(value:VoiceReference|null)=>void;generatingLocal:boolean;
 error:string;onClearError:()=>void;onGenerate:(request:VoiceRequest)=>Promise<boolean>;takes:React.ReactNode;
}){
 const [config,setConfig]=useState<any>(null),[voiceId,setVoiceId]=useState(''),[consent,setConsent]=useState(true),[working,setWorking]=useState(false);
 const [draft,setDraft]=useState(()=>draftRef.current);
 const text=draft??previousText??'';
 const editText=(value:string)=>{draftRef.current=value;setDraft(value)};
 const [models,setModels]=useState<{id:string;name:string}[]>([]),[tuning,setTuningState]=useState<Tuning>(readTuning);
 const area=useRef<HTMLTextAreaElement>(null);
 useEffect(()=>{api('/settings').then(setConfig).catch(()=>{});api('/montage/voice-models').then(r=>setModels(r.models||[])).catch(()=>{})},[]);
 const setTuning=(p:Partial<Tuning>)=>setTuningState(t=>{const next={...t,...p};try{localStorage.setItem(TUNING_KEY,JSON.stringify(next))}catch{}return next});
 const voices:Voice[]=config?voiceList(config.values):[];
 const chosen=voices.find(v=>v.id===voiceId)||voices.find(v=>v.id===config?.values?.elevenlabs_voice_id)||voices[0];
 const fallbackModel=config?.values?.elevenlabs_model||'eleven_v3';
 const modelOptions=useMemo(()=>{const list=[...models];for(const m of VOICE_MODELS)if(!list.some(x=>x.id===m.id))list.push(m);if(!list.some(m=>m.id===fallbackModel))list.push({id:fallbackModel,name:fallbackModel});return list},[models,fallbackModel]);
 const model=modelOptions.some(m=>m.id===tuning.model)?tuning.model:fallbackModel;
 const tags=supportsTags(model);
 const spoken=spokenText(text);
 const connected=!!config?.elevenlabs_key_connected;
 const ready=connected&&!!chosen&&spoken.length>0&&text.trim().length<=MAX_VOICE_TEXT_LENGTH&&consent&&!busy&&!working;
 const tuned=JSON.stringify({...tuning,model:''})!==JSON.stringify(TUNING_DEFAULT);
 const generate=async()=>{if(!ready||!chosen)return;setWorking(true);try{await onGenerate({provider:'elevenlabs',body:{text:text.trim(),voice_id:chosen.id,voice_name:chosen.name,model_id:model,speed:tuning.speed,stability:tuning.stability,similarity:tuning.similarity,style:tuning.style,speaker_boost:tuning.speaker_boost,fresh:!!current,consent:true}})}finally{setWorking(false)}};
 const insertTag=(tag:string)=>{const el=area.current;const at=el?el.selectionStart:text.length,to=el?el.selectionEnd:text.length;const before=text.slice(0,at),insert=(before&&!/\s$/.test(before)?' ':'')+`[${tag}] `;const next=(before+insert+text.slice(to)).slice(0,MAX_VOICE_TEXT_LENGTH);editText(next);requestAnimationFrame(()=>{if(!el)return;el.focus();const pos=Math.min(next.length,at+insert.length);el.setSelectionRange(pos,pos)})};
 return <section className="ai-music ai-voice">
  <div className="ai-music-head"><Mic size={18} aria-hidden="true"/><div><h2>{tr("AI-озвучка текста")}</h2>{provider==='elevenlabs'&&<small>ElevenLabs · {modelOptions.find(m=>m.id===model)?.name||model}</small>}</div></div>
  <Field label={tr("Провайдер озвучки")}><Select value={provider} disabled={busy||working} onChange={e=>onProvider(e.target.value as VoiceProvider)}>
   <option value="elevenlabs">ElevenLabs</option><option value="voxcpm">{tr("VoxCPM2 (локально)")}</option>
  </Select></Field>
  {provider==='voxcpm'?<VoxCPMVoice active={active} busy={busy} generating={generatingLocal} text={text} onText={editText}
   reference={reference} onReference={onReference} onGenerate={(text,source)=>void onGenerate({provider:'voxcpm',text,source})}
   error={error} onClearError={onClearError} hasVoice={!!current}/>:<>
  <p className="muted">{tr("ElevenLabs озвучит весь текст и добавит его на отдельную дорожку. Видео можно добавить позже.")}</p>
  {config&&!connected&&<div className="notice-box"><AlertCircle size={15}/><span>{tr("Ключ ElevenLabs не найден. Добавьте его в")} <a className="inline-link" href="/?settings=voice#settings">{tr("Настройки → Озвучка")}</a>.</span></div>}
  {config&&connected&&!voices.length&&<div className="notice-box"><AlertCircle size={15}/><span>{tr("Голосов пока нет. Добавьте Voice ID в")} <a className="inline-link" href="/?settings=voice#settings">{tr("Настройки → Озвучка")}</a>.</span></div>}
  <div className="form-grid">
   {voices.length>0&&<Field label={tr("Голос")}><Select value={chosen?.id||''} disabled={working} onChange={e=>setVoiceId(e.target.value)}>{voices.map(v=><option key={v.id} value={v.id}>{v.name}{v.id===config?.values?.elevenlabs_voice_id?tr(" · основной"):''}</option>)}</Select></Field>}
   <Field label={tr("Модель")}><Select value={model} disabled={working} onChange={e=>setTuning({model:e.target.value})}>{modelOptions.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
  </div>
  <Field label={tr("Текст озвучки")} hint={tr("{0} / {1} символов",[text.length,MAX_VOICE_TEXT_LENGTH])}>
   <textarea ref={area} rows={6} maxLength={MAX_VOICE_TEXT_LENGTH} value={text} disabled={working} onChange={e=>editText(e.target.value)}/>
  </Field>
  <div className="voice-tags">
   <span className="voice-tags-label">{tr("Интонация")}</span>
   {tags?<>
    <div className="voice-tag-row">{Object.entries(VOICE_TAG_LABEL()).map(([tag,label])=><button key={tag} type="button" className="voice-tag" disabled={working} title={`[${tag}]`} onClick={()=>insertTag(tag)}>{label}</button>)}</div>
    <small>{tr("Тег вставляется в текст там, где стоит курсор, и меняет подачу следующей фразы. Можно писать и свои: [nervous], [excited], [whispers]. В субтитры теги не попадают.")}</small>
   </>:<small>{tr("Эта модель не понимает теги в квадратных скобках — подачей управляют знаки препинания: «!», «?», многоточие и тире дают паузы и акценты. Чтобы прописывать эмоции тегами, выберите модель Eleven v3 или новее.")}</small>}
  </div>
  <details className="voice-tuning" open={tuned||undefined}>
   <summary>{tr("Настройки голоса")}<small>{tuned?tr("изменены · скорость {0}×",[two(tuning.speed)]):tr("как в аккаунте ElevenLabs")}</small></summary>
   <label className="range-label">{tr("Скорость")}<input type="range" min={.7} max={1.2} step={.05} value={tuning.speed} disabled={working} onChange={e=>setTuning({speed:+e.target.value})}/><span className="mini-value">{two(tuning.speed)}×</span></label>
   <label className="range-label">{tr("Стабильность")}<input type="range" min={0} max={1} step={.05} value={tuning.stability} aria-describedby="tuning-stability-hint" disabled={working} onChange={e=>setTuning({stability:+e.target.value})}/><span className="mini-value">{two(tuning.stability)}</span></label>
   <small id="tuning-stability-hint" className="tuning-hint">{tr("Ниже — живее и эмоциональнее, но каждый дубль непредсказуемее. Выше — ровнее и одинаковее.")}</small>
   <label className="range-label">{tr("Сходство с голосом")}<input type="range" min={0} max={1} step={.05} value={tuning.similarity} disabled={working} onChange={e=>setTuning({similarity:+e.target.value})}/><span className="mini-value">{two(tuning.similarity)}</span></label>
   <label className="range-label">{tr("Выразительность")}<input type="range" min={0} max={1} step={.05} value={tuning.style} aria-describedby="tuning-style-hint" disabled={working} onChange={e=>setTuning({style:+e.target.value})}/><span className="mini-value">{two(tuning.style)}</span></label>
   <small id="tuning-style-hint" className="tuning-hint">{tr("Усиливает манеру голоса. Обычно хватает 0–0,3; больше — дольше генерация и выше риск артефактов.")}</small>
   <Toggle label={tr("Усилить сходство (Speaker boost)")} checked={tuning.speaker_boost} onChange={v=>setTuning({speaker_boost:v})}/>
   {tuned&&<Button size="sm" variant="ghost" disabled={working} onClick={()=>setTuning({...TUNING_DEFAULT,model:tuning.model})}>{tr("Сбросить настройки")}</Button>}
  </details>
  <label className="check-row"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>{tr("Разрешаю отправить этот текст в ElevenLabs и потратить кредиты тарифа (1 запрос).")}</label>
  <Button variant="default" disabled={!ready} onClick={generate}>{working?<Loader2 size={15} className="spin"/>:<Mic size={15}/>}{working?tr("ElevenLabs озвучивает…"):current?tr("Новый дубль"):tr("Озвучить текст")}</Button>
  {mediaUrl&&<audio className="voice-preview" aria-label={tr("Озвучка")} controls preload="metadata" src={mediaUrl}/>}
  {current&&!working&&<p className="muted ai-music-meta">{tr("Каждый дубль звучит по-своему, даже с тем же текстом. Новый заменит текущую дорожку «{0}».",[current.label||''])}</p>}
  </>}
  {takes}
 </section>;
}
