import {useCallback,useEffect,useId,useRef,useState,type FormEvent,type RefObject} from 'react';
import {AlertCircle,Check,CheckCircle2,Cpu,HardDriveDownload,Link2,Loader2,Mic,Pause,Pencil,Play,RefreshCw,RotateCcw,Save,Square,Trash2,Upload,X} from 'lucide-react';
import {tr} from '../i18n';
import {api,post} from '../lib';
import {Button} from './ui/button';
import {Select} from './ui/select';

const RATE=24000;
const MAX_FILE_BYTES=20_000_000;
const MAX_TEXT=1000;
const MAX_CAPTURE_MS=29_500;
const WAVE_POINTS=96;
type InstallJob={id:string;status:string;stage:string;progress:number;error:string|null;downloaded:number|null;total:number|null;speed:number|null};
// studio: a Golos Studio the user runs separately; Factory sends it nothing until the user connects it.
type EngineStatus={supported:boolean;installed:boolean;model_bytes:number;install:InstallJob|null;
 running:boolean;starting:boolean;available:boolean;loaded:boolean;loading:boolean;error:string|null;
 studio?:{port:number;found:boolean;connected:boolean}|null};
type EnginePhase='checking'|'unreachable'|'unsupported'|'install'|'installing'|'paused'|'install-failed'|'starting'|'loading'|'ready'|'idle'|'stopped'|'error'|'no-model'|'studio';
type Phase='idle'|'requesting'|'recording'|'preparing';
type SampleWork={controller:AbortController;stop?:()=>void};
export type VoiceReference={name:string;duration:number;wave:Blob;peaks:number[]};

// Adapted from Golos Studio: decode at 24 kHz, downmix, validate and encode mono PCM 16-bit.
async function decode(blob:Blob){
 const context=new OfflineAudioContext(1,1,RATE);
 return context.decodeAudioData(await blob.arrayBuffer());
}

function mono(buffer:AudioBuffer){
 const samples=new Float32Array(buffer.length);
 for(let c=0;c<buffer.numberOfChannels;c++){
  const channel=buffer.getChannelData(c);
  for(let i=0;i<samples.length;i++)samples[i]+=channel[i]/buffer.numberOfChannels;
 }
 return samples;
}

function waveform(samples:Float32Array){
 const peaks=Array.from({length:WAVE_POINTS},(_,index)=>{
  const start=Math.floor(index*samples.length/WAVE_POINTS);
  const end=Math.floor((index+1)*samples.length/WAVE_POINTS);
  let peak=0;
  for(let i=start;i<end;i++)peak=Math.max(peak,Math.abs(samples[i]));
  return peak;
 });
 const max=Math.max(.01,...peaks);
 return peaks.map(value=>(value/max)**.72);
}

function pcmWave(samples:Float32Array){
 const data=new ArrayBuffer(44+samples.length*2);
 const out=new DataView(data);
 const tag=(at:number,value:string)=>Array.from(value).forEach((letter,i)=>out.setUint8(at+i,letter.charCodeAt(0)));
 tag(0,'RIFF');
 out.setUint32(4,data.byteLength-8,true);
 tag(8,'WAVE');
 tag(12,'fmt ');
 out.setUint32(16,16,true);
 out.setUint16(20,1,true);
 out.setUint16(22,1,true);
 out.setUint32(24,RATE,true);
 out.setUint32(28,RATE*2,true);
 out.setUint16(32,2,true);
 out.setUint16(34,16,true);
 tag(36,'data');
 out.setUint32(40,samples.length*2,true);
 samples.forEach((value,i)=>{
  const clipped=Math.min(1,Math.max(-1,value));
  out.setInt16(44+i*2,Math.round(clipped*(clipped<0?32768:32767)),true);
 });
 return new Blob([data],{type:'audio/wav'});
}

async function normalizeSample(blob:Blob,name:string):Promise<VoiceReference>{
 if(blob.size>MAX_FILE_BYTES)throw new Error(tr("Выберите аудиофайл размером до 20 МБ."));
 let buffer:AudioBuffer;
 try{buffer=await decode(blob)}catch{throw new Error(tr("Не удалось открыть запись. Попробуйте файл WAV или MP3."))}
 if(buffer.duration<3||buffer.duration>30)throw new Error(tr("Запись должна длиться от 3 до 30 секунд."));
 const samples=mono(buffer);
 if(!samples.some(value=>Math.abs(value)>.008))throw new Error(tr("Запись слишком тихая. Попробуйте ещё раз ближе к микрофону."));
 return {name,duration:buffer.duration,wave:pcmWave(samples),peaks:waveform(samples)};
}

// Python and libraries after a real installation on Apple Silicon (67 MB + 486 MB).
const LIBRARY_BYTES=600_000_000;
const ACTIVE_JOB=['Queued','Running'];
function enginePhase(status:EngineStatus|null,unreachable:boolean):EnginePhase{
 if(!status)return unreachable?'unreachable':'checking';
 const job=status.install;
 // A running service is usable whatever installed it (also a Golos Studio started by hand, once connected).
 if(status.running)return !status.available?'no-model':status.error?'error':status.loading?'loading':status.loaded?'ready':'idle';
 if(job&&ACTIVE_JOB.includes(job.status))return 'installing';
 if(status.studio?.found&&!status.studio.connected)return 'studio';
 if(!status.supported)return 'unsupported';
 if(!status.installed)return job?.status==='Paused'?'paused':job&&['Failed','Cancelled'].includes(job.status)?'install-failed':'install';
 if(status.starting)return 'starting';
 return status.error?'error':'stopped';
}
// Decimal comma, as in the rest of the editor (montage.tsx `seconds`).
const decimal=(n:number)=>n.toFixed(1).replace('.',',');
// Decimal units, as Finder and Hugging Face show the model size.
const size=(n:number)=>n>=1e9?tr("{0} ГБ",[decimal(n/1e9)]):tr("{0} МБ",[Math.max(1,Math.round(n/1e6))]);
function downloadLine(job:InstallJob){
 if(!job.total||job.downloaded==null)return '';
 const parts=[`${size(job.downloaded)} / ${size(job.total)}`];
 if(job.speed&&job.speed>0&&job.downloaded<job.total){
  parts.push(tr("{0}/с",[size(job.speed)]));
  const minutes=Math.ceil((job.total-job.downloaded)/job.speed/60);
  parts.push(minutes>=60?tr("≈ {0} ч {1} мин",[Math.floor(minutes/60),minutes%60]):tr("≈ {0} мин",[minutes]));
 }
 return parts.join(' · ');
}

export function EngineCard({phase,status,busy,error,onInstall,onPause,onStart,onRefresh,onConnect}:{
 phase:EnginePhase;status:EngineStatus|null;busy:boolean;error:string;
 onInstall:()=>void;onPause:()=>void;onStart:(restart:boolean)=>void;onRefresh:()=>void;onConnect:()=>void;
}){
 const job=status?.install;
 const working=['checking','installing','starting','loading'].includes(phase);
 const good=phase==='ready'||phase==='idle';
 const problem=['unreachable','install-failed','error','no-model','unsupported'].includes(phase);
 const title={
  checking:tr("Проверяю VoxCPM2…"),unreachable:tr("Не удалось проверить VoxCPM2."),
  unsupported:tr("Недоступно на этом компьютере"),install:tr("Нужна установка"),
  installing:job?.status==='Queued'?tr("Установка в очереди"):job?.stage||tr("Установка VoxCPM2"),
  paused:tr("Установка приостановлена"),'install-failed':tr("Установка не завершена"),
  starting:tr("Запускаю локальный движок…"),loading:tr("Загружаю модель в память…"),
  ready:tr("VoxCPM2 готов к озвучке."),idle:tr("Локальный движок запущен"),
  stopped:tr("Движок выгружен из памяти"),error:tr("Ошибка локального движка"),'no-model':tr("Веса модели не найдены"),
  studio:tr("Найдена отдельная Golos Studio"),
 }[phase];
 const text={
  checking:'',unreachable:tr("Сервер Factory не ответил. Обновите статус."),
  unsupported:tr("Локальный VoxCPM2 работает на Mac с Apple Silicon и macOS 14 или новее. Используйте ElevenLabs."),
  install:tr("Один раз скачаются библиотеки (около {0}) и модель ({1}). Потом озвучка работает на этом Mac без интернета и без оплаты за запрос.",[size(LIBRARY_BYTES),size(status?.model_bytes||0)]),
  installing:tr("Пока идёт установка, можно записать образец голоса и подготовить текст."),
  paused:tr("Скачанное сохранено: установка продолжится с того же места."),
  'install-failed':job?.status==='Failed'&&job.error?job.error:tr("Установка остановлена. Скачанное сохранено: установка продолжится с того же места."),
  starting:tr("Обычно это несколько секунд."),loading:tr("Первый раз это может занять до минуты."),
  ready:tr("Озвучка выполняется на этом Mac."),idle:tr("Модель загрузится в память при первой озвучке."),
  stopped:tr("Без озвучки движок освобождает память. Он запустится сам при следующей озвучке."),
  error:status?.error||'','no-model':tr("Голосовой сервис запущен, но не видит файлы модели."),
  studio:tr("Она отвечает на порту {0}. Если вы запустили её сами, подключите: образец и текст будут уходить только в неё.",[status?.studio?.port??8787]),
 }[phase];
 const canInstall=!!status?.supported&&!status.installed;
 const action=phase==='install'||(phase==='no-model'&&canInstall)?<Button type="button" variant="default" size="sm" disabled={busy} onClick={onInstall}><HardDriveDownload size={14} aria-hidden="true"/>{tr("Установить VoxCPM2")}</Button>
  :phase==='installing'&&job?<Button type="button" size="sm" disabled={busy} onClick={onPause}><Pause size={14} aria-hidden="true"/>{tr("Приостановить")}</Button>
  :phase==='paused'?<Button type="button" variant="default" size="sm" disabled={busy} onClick={onInstall}><Play size={14} aria-hidden="true"/>{tr("Продолжить установку")}</Button>
  :phase==='install-failed'?<Button type="button" variant="default" size="sm" disabled={busy} onClick={onInstall}><RotateCcw size={14} aria-hidden="true"/>{tr("Повторить установку")}</Button>
  :phase==='studio'?<Button type="button" variant="default" size="sm" disabled={busy} onClick={onConnect}><Link2 size={14} aria-hidden="true"/>{tr("Подключить")}</Button>
  :phase==='stopped'?<Button type="button" size="sm" disabled={busy} onClick={()=>onStart(false)}><Play size={14} aria-hidden="true"/>{tr("Запустить сейчас")}</Button>
  :phase==='error'?<Button type="button" size="sm" disabled={busy} onClick={()=>onStart(true)}><RotateCcw size={14} aria-hidden="true"/>{tr("Запустить снова")}</Button>
  :phase==='unreachable'||phase==='unsupported'?<Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onRefresh}><RefreshCw size={14} aria-hidden="true"/>{tr("Обновить статус")}</Button>
  :null;
 const Icon=working?Loader2:good?CheckCircle2:problem?AlertCircle:phase==='install'||phase==='paused'?HardDriveDownload:Cpu;
 const line=phase==='installing'&&job?downloadLine(job):'';
 return <div className={`voxcpm-engine ${good?'ready':problem?'problem':''}`}>
  <div className="voxcpm-engine-row">
   <Icon size={16} className={working?'spin':undefined} aria-hidden="true"/>
   <div className="voxcpm-engine-text" role="status">
    <strong>{title}</strong>
    {text&&<small>{text}</small>}
   </div>
   {action}
  </div>
  {phase==='installing'&&job&&<>
   <div className="progress" role="progressbar" aria-label={tr("Установка VoxCPM2")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(job.progress)}><i style={{width:`${Math.max(2,job.progress)}%`}}/></div>
   <small className="voxcpm-engine-meta">{Math.round(job.progress)}%{line&&' · '+line}</small>
  </>}
  {error&&<small className="inline-error" role="alert">{error}</small>}
 </div>;
}

function Waveform({peaks}:{peaks:number[]}){
 return <svg className="voxcpm-wave" viewBox={`0 0 ${WAVE_POINTS*4} 32`} preserveAspectRatio="none" aria-hidden="true">
  {peaks.map((peak,i)=>{const height=Math.max(2,peak*28);return <rect key={i} x={i*4+1} y={(32-height)/2} width={2} height={height} rx={1}/>})}
 </svg>;
}

function ReferencePreview({reference}:{reference:VoiceReference}){
 const [url,setUrl]=useState('');
 useEffect(()=>{
  const next=URL.createObjectURL(reference.wave);
  setUrl(next);
  return ()=>URL.revokeObjectURL(next);
 },[reference.wave]);
 return <>
  <Waveform peaks={reference.peaks}/>
  {url&&<audio className="voice-preview" aria-label={tr("Образец голоса")} controls preload="metadata" src={url}/>}
 </>;
}

// A saved voice or any audio by URL: waveform and player.
function AudioPreview({url,label}:{url:string;label:string}){
 const [peaks,setPeaks]=useState<number[]|null>(null);
 useEffect(()=>{
  const controller=new AbortController();
  setPeaks(null);
  (async()=>{
   const response=await fetch(url,{signal:controller.signal});
   if(!response.ok)return;
   const buffer=await decode(await response.blob());
   if(!controller.signal.aborted)setPeaks(waveform(mono(buffer)));
  })().catch(()=>{});
  return ()=>controller.abort();
 },[url]);
 return <>
  {peaks&&<Waveform peaks={peaks}/>}
  <audio className="voice-preview" aria-label={label} controls preload="metadata" src={url}/>
 </>;
}

// ---------------------------------------------------------------- engine status

export function useEngine({active,generating=false,autoStart=false}:{active:boolean;generating?:boolean;autoStart?:boolean}){
 const [status,setStatus]=useState<EngineStatus|null>(null),[statusFailed,setStatusFailed]=useState(false),[revision,setRevision]=useState(0);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const autoStarted=useRef(false);
 const phase=enginePhase(status,statusFailed);

 useEffect(()=>{
  if(!active||generating)return;
  const controller=new AbortController();
  api<EngineStatus>('/montage/voice/voxcpm/status',{signal:controller.signal,cache:'no-store'})
   .then(value=>{if(!controller.signal.aborted){setStatus(value);setStatusFailed(false)}})
   .catch(()=>{if(!controller.signal.aborted)setStatusFailed(true)});
  return ()=>controller.abort();
 },[active,revision,generating]);

 // Poll fast while something changes (installation, start-up, loading the model) and slowly otherwise,
 // so an idle unload or a crash of the engine reaches the card.
 const changing=phase==='installing'||phase==='starting'||phase==='loading';
 useEffect(()=>{
  if(!active||generating||phase==='unsupported')return;
  const timer=window.setTimeout(()=>setRevision(n=>n+1),changing?1500:15000);
  return ()=>clearTimeout(timer);
 },[active,generating,changing,phase,status]);

 const run=async(task:()=>Promise<unknown>)=>{
  setBusy(true);
  setError('');
  try{await task()}
  catch(issue){setError((issue as Error).message)}
  finally{setBusy(false);setRevision(n=>n+1)}
 };
 const start=(restart:boolean)=>run(()=>post('/montage/voice/voxcpm/start'+(restart?'?restart=true':'')).then(setStatus));
 // Choosing VoxCPM2 in the editor is the intent to use it: start the installed engine once per visit.
 useEffect(()=>{if(!active)autoStarted.current=false},[active]);
 useEffect(()=>{
  if(!autoStart||!active||generating||phase!=='stopped'||autoStarted.current)return;
  autoStarted.current=true;
  void start(false);
 },[autoStart,active,generating,phase]);

 const card=<EngineCard phase={phase} status={status} busy={busy||generating} error={error}
  onInstall={()=>void run(()=>post('/montage/voice/voxcpm/install'))}
  onPause={()=>{const job=status?.install;if(job)void run(()=>post(`/jobs/${job.id}/pause`))}}
  onStart={restart=>void start(restart)} onRefresh={()=>setRevision(n=>n+1)}
  onConnect={()=>void run(()=>post('/montage/voice/voxcpm/studio').then(setStatus))}/>;
 return {status,phase,card};
}

// ---------------------------------------------------------------- voice sample capture

function useSampleCapture(active:boolean,onSample:(sample:VoiceReference)=>void,onBegin:()=>void=()=>{}){
 const [phase,setPhase]=useState<Phase>('idle'),[error,setError]=useState(''),[elapsed,setElapsed]=useState(0);
 const work=useRef<SampleWork|null>(null);
 useEffect(()=>{
  if(!active)setPhase('idle');
  return ()=>{
   work.current?.controller.abort();
   work.current=null;
  };
 },[active]);

 const begin=(next:Phase)=>{
  if(work.current)return null;
  const current:SampleWork={controller:new AbortController()};
  work.current=current;
  onBegin();
  setError('');
  setPhase(next);
  return current;
 };
 const finish=(current:SampleWork)=>{
  if(current.controller.signal.aborted)return;
  work.current=null;
  setPhase('idle');
 };
 const read=async(blob:Blob,name:string,current:SampleWork)=>{
  setPhase('preparing');
  try{
   const sample=await normalizeSample(blob,name);
   if(!current.controller.signal.aborted)onSample(sample);
  }catch(issue){
   if(!current.controller.signal.aborted)setError((issue as Error).message);
  }finally{finish(current)}
 };
 const record=async()=>{
  if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder){
   setError(tr("Запись с микрофона недоступна. Загрузите аудиофайл."));
   return;
  }
  const current=begin('requesting');
  if(!current)return;
  const signal=current.controller.signal;
  let release=()=>{};
  try{
   const stream=await navigator.mediaDevices.getUserMedia({audio:true});
   release=()=>stream.getTracks().forEach(track=>track.stop());
   if(signal.aborted){release();return}
   const recorder=new MediaRecorder(stream);
   const parts:Blob[]=[];
   const started=performance.now();
   const stop=()=>{if(recorder.state==='recording')recorder.stop()};
   current.stop=()=>{setPhase('preparing');stop()};
   recorder.ondataavailable=event=>{if(event.data.size)parts.push(event.data)};
   recorder.onstop=()=>{
    release();
    if(!signal.aborted)void read(new Blob(parts,{type:recorder.mimeType}),tr("Запись с микрофона"),current);
   };
   recorder.onerror=()=>{
    current.controller.abort();
    work.current=null;
    setPhase('idle');
    setError(tr("Запись прервалась. Попробуйте снова или загрузите файл."));
   };
   const clock=window.setInterval(()=>setElapsed(Math.min(30,Math.floor((performance.now()-started)/1000))),250);
   const timeout=window.setTimeout(current.stop,MAX_CAPTURE_MS);
   release=()=>{
    clearInterval(clock);
    clearTimeout(timeout);
    stream.getTracks().forEach(track=>track.stop());
   };
   signal.addEventListener('abort',()=>{stop();release()},{once:true});
   recorder.start(250);
   setElapsed(0);
   setPhase('recording');
  }catch(issue){
   release();
   if(signal.aborted)return;
   setError((issue as Error).name==='NotAllowedError'
    ?tr("Разрешите доступ к микрофону или загрузите аудиофайл.")
    :tr("Запись с микрофона недоступна. Загрузите аудиофайл."));
   finish(current);
  }
 };
 const upload=(file:File)=>{const current=begin('preparing');if(current)void read(file,file.name,current)};
 const message=phase==='requesting'?tr("Ожидаю разрешения на микрофон…"):phase==='recording'?tr("Идёт запись"):phase==='preparing'?tr("Проверяю запись…"):'';
 return {phase,error,setError,elapsed,record,upload,stop:()=>work.current?.stop?.(),recording:phase==='recording',working:phase!=='idle',message};
}
type Capture=ReturnType<typeof useSampleCapture>;

function SampleControls({capture,disabled,recordRef}:{capture:Capture;disabled:boolean;recordRef?:RefObject<HTMLButtonElement|null>}){
 const file=useRef<HTMLInputElement>(null);
 return <>
  <div className="button-row voxcpm-controls">
   <button ref={recordRef} type="button" className="button secondary small" disabled={(disabled||capture.working)&&!capture.recording} onClick={()=>capture.recording?capture.stop():void capture.record()}>
    {capture.recording?<Square size={14} aria-hidden="true"/>:<Mic size={14} aria-hidden="true"/>}{capture.recording?tr("Остановить запись"):tr("Записать голос")}
   </button>
   <Button type="button" size="sm" disabled={disabled||capture.working} onClick={()=>file.current?.click()}><Upload size={14} aria-hidden="true"/>{tr("Загрузить аудио")}</Button>
   <input ref={file} type="file" accept="audio/*,.wav,.mp3,.m4a,.aac,.ogg,.flac,.webm" hidden onChange={event=>{
    const selected=event.currentTarget.files?.[0];
    event.currentTarget.value='';
    if(selected)capture.upload(selected);
   }}/>
  </div>
  <small className="voxcpm-message" role="status">{capture.message}</small>
  {capture.recording&&<small className="muted">{tr("{0} с",[capture.elapsed])} / 30</small>}
 </>;
}

function SampleName({reference,disabled,onRemove}:{reference:VoiceReference;disabled:boolean;onRemove:()=>void}){
 return <div className="voxcpm-sample-name">
  <small title={reference.name}>{reference.name} · {tr("{0} с",[decimal(reference.duration)])}</small>
  <Button type="button" size="icon" variant="ghost" aria-label={tr("Удалить образец голоса")} disabled={disabled} onClick={onRemove}><Trash2 size={14} aria-hidden="true"/></Button>
 </div>;
}

// ---------------------------------------------------------------- My voices

export type SavedVoice={id:string;name:string;duration:number;created_at:number;used_at:number|null;url:string};
const VOICES='/montage/voice/voxcpm/voices';
const CHOICE_KEY='vds-voxcpm-voice';
const NEW_SAMPLE='';

export function useVoices(enabled=true){
 const [voices,setVoices]=useState<SavedVoice[]|null>(null),[limit,setLimit]=useState(20),[error,setError]=useState('');
 const refresh=useCallback(()=>api<{voices:SavedVoice[];limit:number}>(VOICES).then(r=>{setVoices(r.voices);setLimit(r.limit);setError('')}).catch(issue=>setError((issue as Error).message)),[]);
 useEffect(()=>{if(enabled)void refresh()},[enabled,refresh]);
 const save=async(name:string,wave:Blob)=>{
  const form=new FormData();
  form.set('name',name);
  form.set('consent','true');
  form.set('sample',wave,'sample.wav');
  const voice=await api<SavedVoice>(VOICES,{method:'POST',body:form});
  await refresh();
  return voice;
 };
 const rename=async(id:string,name:string)=>{await api(`${VOICES}/${id}`,{method:'PATCH',body:JSON.stringify({name})});await refresh()};
 const remove=async(id:string)=>{await api(`${VOICES}/${id}`,{method:'DELETE'});await refresh()};
 return {voices,limit,error,refresh,save,rename,remove};
}

// The sample belongs to the speaker: saving or using it needs their consent.
function ConsentCheck({checked,onChange,disabled}:{checked:boolean;onChange:(value:boolean)=>void;disabled?:boolean}){
 return <label className="check-row voxcpm-consent"><input type="checkbox" checked={checked} disabled={disabled} onChange={e=>onChange(e.target.checked)}/>{tr("Это мой голос, или у меня есть согласие его владельца")}</label>;
}

function SaveVoice({reference,consent,disabled,full,onSave}:{reference:VoiceReference;consent:boolean;disabled:boolean;full:boolean;onSave:(name:string)=>Promise<void>}){
 const [name,setName]=useState(''),[saving,setSaving]=useState(false),[error,setError]=useState('');
 const id=useId();
 useEffect(()=>{setName('');setError('')},[reference]);
 const save=async()=>{
  if(!name.trim()){setError(tr("Введите название голоса."));return}
  if(!consent){setError(tr("Подтвердите, что это ваш голос или у вас есть согласие его владельца."));return}
  setSaving(true);setError('');
  try{await onSave(name.trim())}
  catch(issue){setError((issue as Error).message)}
  finally{setSaving(false)}
 };
 return <div className="voxcpm-save">
  <label className="field"><span>{tr("Сохранить в «Мои голоса»")}</span>
   <div className="voxcpm-save-row">
    <input id={id} value={name} maxLength={60} disabled={disabled||saving||full} placeholder={tr("Например: Анна, спокойный")} aria-describedby={id+'-error'}
     onChange={e=>{setName(e.target.value);setError('')}} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();void save()}}}/>
    <Button type="button" size="sm" disabled={disabled||saving||full} onClick={()=>void save()}>{saving?<Loader2 size={14} className="spin" aria-hidden="true"/>:<Save size={14} aria-hidden="true"/>}{tr("Сохранить")}</Button>
   </div>
  </label>
  {full&&<small>{tr("Сохранено максимум голосов. Удалите ненужный в Настройках → Озвучка.")}</small>}
  <small id={id+'-error'} className="inline-error voxcpm-message" role="alert">{error}</small>
 </div>;
}

// ---------------------------------------------------------------- editor panel

export type VoxCPMSource={voiceId:string}|{wave:Blob};

export function VoxCPMVoice({active,busy,generating,text,onText,reference,onReference,onGenerate,error,onClearError,hasVoice}:{
 active:boolean;busy:boolean;generating:boolean;text:string;onText:(text:string)=>void;reference:VoiceReference|null;
 onReference:(sample:VoiceReference|null)=>void;onGenerate:(text:string,source:VoxCPMSource)=>void;
 error:string;onClearError:()=>void;hasVoice:boolean;
}){
 const engine=useEngine({active,generating,autoStart:true});
 const library=useVoices(active);
 const [choice,setChoiceState]=useState<string|null>(()=>{try{return localStorage.getItem(CHOICE_KEY)}catch{return null}});
 const setChoice=(value:string)=>{setChoiceState(value);try{localStorage.setItem(CHOICE_KEY,value)}catch{}};
 const [consent,setConsent]=useState(false),[textError,setTextError]=useState('');
 const capture=useSampleCapture(active,sample=>{onReference(sample);setConsent(false)},onClearError);
 const area=useRef<HTMLTextAreaElement>(null),recordButton=useRef<HTMLButtonElement>(null);
 const id=useId();
 const voices=library.voices||[];
 // An explicit «new sample» choice stays; otherwise the stored voice, or the most recently used one.
 const voice=choice===NEW_SAMPLE?null:voices.find(v=>v.id===choice)||voices[0]||null;
 const count=Array.from(text).length;
 const inputBusy=busy||capture.working;
 const canGenerate=['ready','idle','loading','starting','stopped'].includes(engine.phase);

 const submit=(event:FormEvent<HTMLFormElement>)=>{
  event.preventDefault();
  if(inputBusy||!canGenerate)return;
  onClearError();
  const clean=text.trim();
  if(!clean||Array.from(clean).length>MAX_TEXT){
   setTextError(tr("Введите текст длиной от 1 до 1000 символов."));
   area.current?.focus();
   return;
  }
  if(voice){onGenerate(clean,{voiceId:voice.id});return}
  if(!reference){
   capture.setError(tr("Запишите или загрузите образец голоса."));
   recordButton.current?.focus();
   return;
  }
  if(!consent){
   capture.setError(tr("Подтвердите, что это ваш голос или у вас есть согласие его владельца."));
   return;
  }
  onGenerate(clean,{wave:reference.wave});
 };

 return <form className="voxcpm-form" onSubmit={submit}>
  {engine.card}
  {engine.phase!=='unsupported'&&<>
  <div className="voxcpm-card voxcpm-sample" role="group" aria-labelledby={id+'-sample-title'} aria-describedby={id+'-sample-hint '+id+'-sample-error'}>
   <div className="voxcpm-card-title">
    <strong id={id+'-sample-title'}>{voices.length?tr("Голос"):tr("Образец голоса")}</strong>
    <small id={id+'-sample-hint'}>{voice?tr("Сохранённый образец · {0} с. Голосами можно управлять в Настройках → Озвучка.",[decimal(voice.duration)]):tr("Запишите или загрузите 3–30 секунд голоса.")}</small>
   </div>
   {voices.length>0&&<Select aria-label={tr("Голос")+': '+(voice?voice.name:tr("Новый образец…"))} value={voice?.id??NEW_SAMPLE} disabled={inputBusy} onChange={e=>{setChoice(e.target.value);capture.setError('');onClearError()}}>
    {voices.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}
    <option value={NEW_SAMPLE}>{tr("Новый образец…")}</option>
   </Select>}
   {voice?<AudioPreview key={voice.id} url={voice.url} label={tr("Образец голоса «{0}»",[voice.name])}/>:<>
    <SampleControls capture={capture} disabled={busy} recordRef={recordButton}/>
    {reference&&!capture.working&&<>
     <SampleName reference={reference} disabled={busy} onRemove={()=>{onReference(null);setConsent(false);capture.setError('');onClearError()}}/>
     <ReferencePreview reference={reference}/>
     <ConsentCheck checked={consent} disabled={busy} onChange={value=>{setConsent(value);capture.setError('')}}/>
     <SaveVoice reference={reference} consent={consent} disabled={busy} full={voices.length>=library.limit}
      onSave={async name=>{const saved=await library.save(name,reference.wave);setChoice(saved.id);onReference(null);setConsent(false)}}/>
    </>}
   </>}
   <small id={id+'-sample-error'} className="inline-error voxcpm-message" role="alert">{capture.error||library.error}</small>
  </div>
  <label className="field">
   <span>{tr("Текст озвучки")}</span>
   <textarea ref={area} rows={5} value={text} disabled={generating} aria-invalid={!!textError}
    aria-describedby={id+'-count '+id+'-text-error'} onChange={event=>{
     onText(event.target.value);
     setTextError('');
     onClearError();
    }}/>
   <small id={id+'-count'}>{tr("{0} / {1} символов",[count,MAX_TEXT])}</small>
  </label>
  <small id={id+'-text-error'} className="inline-error voxcpm-message" role="alert">{textError}</small>
  <div>
   <Button type="submit" variant="default" disabled={inputBusy||!canGenerate}>
    {generating?<Loader2 size={15} className="spin" aria-hidden="true"/>:<Mic size={15} aria-hidden="true"/>}
    {generating?tr("VoxCPM2 озвучивает…"):hasVoice?tr("Новый дубль"):tr("Озвучить текст")}
   </Button>
  </div>
  <small className="voxcpm-message muted" role="status">{generating?(engine.status?.loaded?tr("VoxCPM2 озвучивает…"):tr("Первая озвучка дольше: модель загружается в память.")):''}</small>
  <small className="inline-error voxcpm-message" role="alert">{error}</small>
  </>}
 </form>;
}

// ---------------------------------------------------------------- Settings → Voice

function VoiceRow({voice,onRename,onRemove}:{voice:SavedVoice;onRename:(name:string)=>Promise<void>;onRemove:()=>Promise<void>}){
 const [mode,setMode]=useState<'view'|'listen'|'rename'>('view'),[name,setName]=useState(voice.name),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const input=useRef<HTMLInputElement>(null),renameButton=useRef<HTMLButtonElement>(null),wasRenaming=useRef(false);
 // Focus goes into the field, and back to «Rename» when the field closes.
 useEffect(()=>{if(mode==='rename'){input.current?.select();wasRenaming.current=true}else if(wasRenaming.current){wasRenaming.current=false;renameButton.current?.focus()}},[mode]);
 const act=async(task:()=>Promise<void>,after:()=>void=()=>{})=>{setBusy(true);setError('');try{await task();after()}catch(issue){setError((issue as Error).message)}finally{setBusy(false)}};
 const rename=()=>{if(!name.trim()){setError(tr("Введите название голоса."));input.current?.focus();return}if(name.trim()===voice.name){setMode('view');return}void act(()=>onRename(name.trim()),()=>setMode('view'))};
 const date=new Date(voice.created_at*1000).toLocaleDateString(undefined,{day:'numeric',month:'short'});
 return <li className="voxcpm-voice-row">
  <div className="voxcpm-voice-line">
   {mode==='rename'?<form className="voxcpm-rename" onSubmit={e=>{e.preventDefault();rename()}}>
    <input ref={input} aria-label={tr("Новое название голоса")} aria-invalid={!!error} aria-describedby={'voice-error-'+voice.id} value={name} maxLength={60} disabled={busy} onChange={e=>{setName(e.target.value);setError('')}} onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();setName(voice.name);setMode('view')}}}/>
    <Button type="submit" size="icon" variant="ghost" disabled={busy} aria-label={tr("Сохранить название")}><Check size={15} aria-hidden="true"/></Button>
    <Button type="button" size="icon" variant="ghost" disabled={busy} aria-label={tr("Отменить переименование")} onClick={()=>{setName(voice.name);setMode('view')}}><X size={15} aria-hidden="true"/></Button>
   </form>:<>
    <div className="voxcpm-voice-name"><strong>{voice.name}</strong><small>{tr("{0} с",[decimal(voice.duration)])} · {tr("сохранён {0}",[date])}</small></div>
    <Button type="button" size="icon" variant="ghost" aria-pressed={mode==='listen'} aria-label={tr("Прослушать «{0}»",[voice.name])} onClick={()=>setMode(mode==='listen'?'view':'listen')}>{mode==='listen'?<Pause size={15} aria-hidden="true"/>:<Play size={15} aria-hidden="true"/>}</Button>
    <button ref={renameButton} type="button" className="button ghost icon-only" disabled={busy} aria-label={tr("Переименовать «{0}»",[voice.name])} onClick={()=>{setName(voice.name);setError('');setMode('rename')}}><Pencil size={14} aria-hidden="true"/></button>
    <Button type="button" size="icon" variant="ghost" disabled={busy} aria-label={tr("Удалить «{0}»",[voice.name])} onClick={()=>{if(confirm(tr("Удалить голос «{0}»? Готовые дубли в монтажах останутся.",[voice.name])))void act(onRemove)}}><Trash2 size={14} aria-hidden="true"/></Button>
   </>}
  </div>
  {mode==='listen'&&<div className="voxcpm-voice-listen"><AudioPreview url={voice.url} label={tr("Образец голоса «{0}»",[voice.name])}/></div>}
  <small id={'voice-error-'+voice.id} className="inline-error voxcpm-message" role="alert">{error}</small>
 </li>;
}

function AddVoice({full,onSave}:{full:boolean;onSave:(name:string,wave:Blob)=>Promise<void>}){
 const [reference,setReference]=useState<VoiceReference|null>(null),[consent,setConsent]=useState(false);
 const capture=useSampleCapture(true,sample=>{setReference(sample);setConsent(false)});
 return <div className="voxcpm-card voxcpm-add" role="group" aria-label={tr("Новый голос")}>
  <div className="voxcpm-card-title"><strong>{tr("Новый голос")}</strong><small>{tr("Запишите или загрузите 3–30 секунд чистой речи одного человека, без музыки и шума.")}</small></div>
  {full?<small>{tr("Сохранено максимум голосов. Удалите ненужный, чтобы добавить новый.")}</small>:<>
   <SampleControls capture={capture} disabled={false}/>
   {reference&&!capture.working&&<>
    <SampleName reference={reference} disabled={false} onRemove={()=>{setReference(null);setConsent(false)}}/>
    <ReferencePreview reference={reference}/>
    <ConsentCheck checked={consent} onChange={setConsent}/>
    <SaveVoice reference={reference} consent={consent} disabled={false} full={full} onSave={async name=>{await onSave(name,reference.wave);setReference(null);setConsent(false)}}/>
   </>}
   <small className="inline-error voxcpm-message" role="alert">{capture.error}</small>
  </>}
 </div>;
}

export function VoxCPMSettings(){
 const engine=useEngine({active:true});
 const library=useVoices(true);
 const voices=library.voices;
 const heading=useRef<HTMLSpanElement>(null);
 return <div className="settings-row integration-settings"><div><h2>{tr("VoxCPM2 · на этом Mac")}</h2><p>{tr("Бесплатная озвучка без интернета: модель повторяет голос по короткому образцу. Работает на Mac с Apple Silicon.")}</p><p>{tr("Сохранённые голоса появляются в Монтаже → Звук → Озвучка. Используйте только свой голос или голос человека, который дал согласие.")}</p></div>
  <div className="panel settings-form voxcpm-settings">
   {engine.card}
   {engine.phase!=='unsupported'&&<>
    <div className="voice-list-head"><span ref={heading} tabIndex={-1}>{tr("Мои голоса")}</span><small>{voices==null?tr("Загружаю список…"):voices.length?tr("{0} из {1}. Последний использованный — первый в списке.",[voices.length,library.limit]):tr("Голосов пока нет. Добавьте первый ниже.")}</small></div>
    {voices&&voices.length>0&&<ul className="voice-list voxcpm-voices">{voices.map(v=><VoiceRow key={v.id} voice={v} onRename={name=>library.rename(v.id,name)} onRemove={async()=>{await library.remove(v.id);heading.current?.focus()}}/>)}</ul>}
    <small className="inline-error voxcpm-message" role="alert">{library.error}</small>
    {voices&&<AddVoice full={voices.length>=library.limit} onSave={async(name,wave)=>{await library.save(name,wave)}}/>}
   </>}
  </div>
 </div>;
}
