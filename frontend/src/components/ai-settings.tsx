import {tr} from '../i18n';
import {VoxCPMSettings} from './voxcpm-voice';
import {Select} from './ui/select';
import {useEffect,useState,type ReactNode} from 'react';
import {AlertCircle,ExternalLink,Loader2,Plus,Trash2} from 'lucide-react';
import {Button} from './ui/button';
import {api,post,voiceList,type Clip,type Voice} from '../lib';

const KNOWN_VOICE_MODELS=[{id:'eleven_v4',name:'Eleven v4'},{id:'eleven_v3',name:'Eleven v3'},{id:'eleven_multilingual_v2',name:'Eleven Multilingual v2'},{id:'eleven_flash_v2_5',name:'Eleven Flash v2.5'}];
const voiceModelOptions=(models:{id:string;name:string}[],current:string)=>{const list=[...KNOWN_VOICE_MODELS];for(const m of models)if(m?.id&&!list.some(x=>x.id===m.id))list.push({id:m.id,name:m.name||m.id});if(current&&!list.some(x=>x.id===current))list.push({id:current,name:current});return list};
const Field=({label,hint,children}:{label:string;hint?:string;children:ReactNode})=><label className="field"><span>{label}</span>{children}{hint&&<small>{hint}</small>}</label>;
type Props={config:any;values:any;change:(key:string,value:any)=>void;keys:Record<string,string>;setKey:(key:string,value:string)=>void;save:()=>Promise<any>};

function useAction(save:Props['save']){
 const [busy,setBusy]=useState(''),[error,setError]=useState(''),[note,setNote]=useState(''),[last,setLast]=useState('');
 const action=async(name:string,fn:()=>Promise<any>)=>{
  setBusy(name);setLast(name);setError('');setNote('');
  try{if(!(await save()))return;const result=await fn();setNote(result.note||tr("Готово"));return result}
  catch(e){setError(e instanceof Error?e.message:String(e));return null}
  finally{setBusy('')}
 };
 return {busy,error,note,action,last};
}
function Result({busy,error,note}:{busy:string;error:string;note:string}){
 return <>{busy&&<p role="status" className="integration-note"><Loader2 size={14} className="spin"/> {tr("Выполняю запрос…")}</p>}{error&&<p role="alert" className="inline-error">{error}</p>}{note&&<p role="status" className="integration-note">{note}</p>}</>;
}

export function AISettings({config,values,change,keys,setKey,save}:Props){
 const {busy,error,note,action}=useAction(save),[models,setModels]=useState<any[]>([]);
 const openai=values.provider==='openai',cloud=values.provider!=='local';
 const provider=openai?'OpenAI':'Gemini',keyField=openai?'openai_api_key':'api_key';
 const modelField=openai?'openai_model':'model';
 const connected=openai?config.openai_key_connected:config.key_connected;
 const budget=openai?'openai_budget_usd':'budget_usd',limit=openai?'openai_request_limit':'cloud_request_limit';
 const input=openai?'openai_input_price_per_million':'input_price_per_million',output=openai?'openai_output_price_per_million':'output_price_per_million';
 const usage=openai?config.integration_usage?.openai:null;
 return <>
  <div className="settings-row integration-settings"><div><h2>{tr("Анализ видео")}</h2><p>{tr("OpenAI оценивает транскрипцию и выборочные кадры. Gemini получает транскрипцию и аудиовизуальные превью. Локальный режим работает без API.")}</p><p>{tr("Для нового английского сценария откройте вкладку «AI-проба».")}</p></div>
   <div className="panel settings-form">
    <Field label={tr("Провайдер")}><Select value={values.provider} onChange={e=>{change('provider',e.target.value);setModels([])}}><option value="local">{tr("Local · Whisper + эвристика")}</option><option value="openai">{tr("OpenAI · транскрипция + кадры")}</option><option value="gemini">{tr("Google Gemini · мультимодальный анализ")}</option></Select></Field>
    <label className="toggle-row"><div><span>{tr("Разрешить облачную обработку")}</span><small>{tr("При запуске анализа дополнительно подтвердите отправку материала выбранному провайдеру.")}</small></div><input type="checkbox" role="switch" checked={values.cloud_enabled} onChange={e=>change('cloud_enabled',e.target.checked)}/></label>
    {cloud&&<>
     <Field label={provider+' API key'} hint={connected?tr("Ключ сохранён на этом компьютере; его значение не возвращается в браузер."):tr("Вставьте ключ провайдера и сохраните настройки.")}><input type="password" autoComplete="new-password" value={keys[keyField]||''} onChange={e=>setKey(keyField,e.target.value)} placeholder={connected?tr("Ключ сохранён · введите для замены"):tr("Вставьте API key")}/></Field>
     <div className="button-row"><Button disabled={!!busy} onClick={async()=>{const r=await action('connection',()=>post(openai?'/settings/test-openai':'/settings/test-connection'));if(r)setModels(r.models)}}>Test connection</Button><Button variant="ghost" disabled={!!busy||!connected} onClick={()=>{if(confirm(tr("Удалить сохранённый ключ {0}?",[provider])))action('delete',()=>api('/settings',{method:'PUT',body:JSON.stringify({values:{},[keyField]:''})}))}}>{tr("Удалить ключ")}</Button></div>
     <Field label={tr("Модель ")+provider} hint={tr("Выберите модель с поддержкой изображений и structured outputs. Список моделей не подтверждает эти возможности или наличие средств.")}><input list="provider-models" value={values[modelField]} onChange={e=>change(modelField,e.target.value)} placeholder={tr("Выберите после Test connection")}/><datalist id="provider-models">{models.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</datalist></Field>
     <a className="text-link" href={openai?'https://platform.openai.com/api-keys':'https://aistudio.google.com/apikey'} target="_blank" rel="noreferrer">{tr("Открыть API-ключи")} {provider}<ExternalLink size={13}/></a>
    </>}
    <Result busy={busy} error={error} note={note}/>
    <Field label={tr("Модель Whisper")} hint={tr("Распознавание речи выполняется локально.")}><Select value={values.whisper_model} onChange={e=>change('whisper_model',e.target.value)}>{['mlx-community/whisper-tiny','mlx-community/whisper-base','mlx-community/whisper-small'].map(m=><option key={m}>{m}</option>)}</Select></Field>
   </div>
  </div>
  {cloud&&<div className="settings-row integration-settings"><div><h2>{tr("Расходы")} {provider}</h2><p>{tr("Укажите актуальные тарифы выбранной модели. Бюджет оценочный и накопительный, не суточный. При неизвестных ценах и активном бюджете генерация блокируется.")}</p>{usage&&<p>{usage.requests} {tr("попыток генерации · оценка")} {usage.estimated_cost==null?'—':'$'+usage.estimated_cost.toFixed(4)}</p>}<a className="text-link" href={openai?'https://developers.openai.com/api/docs/pricing':'https://ai.google.dev/gemini-api/docs/pricing'} target="_blank" rel="noreferrer">{tr("Тарифы")} {provider}<ExternalLink size={13}/></a></div>
   <div className="panel settings-form"><div className="form-grid">
    <Field label={tr("Бюджет USD · 0 = выключен")}><input type="number" min={0} step="0.1" value={values[budget]} onChange={e=>change(budget,+e.target.value)}/></Field>
    <Field label={tr("Лимит запросов")}><input type="number" min={1} step={1} value={values[limit]} onChange={e=>change(limit,+e.target.value)}/></Field>
    <Field label={tr("Вход / 1 млн токенов, USD")}><input type="number" min={0} step="0.01" value={values[input]??''} placeholder={tr("Не указан")} onChange={e=>change(input,e.target.value===''?null:+e.target.value)}/></Field>
    <Field label={tr("Выход / 1 млн токенов, USD")}><input type="number" min={0} step="0.01" value={values[output]??''} placeholder={tr("Не указан")} onChange={e=>change(output,e.target.value===''?null:+e.target.value)}/></Field>
   </div><Field label={tr("Максимум выходных токенов")} hint={tr("Включает reasoning-токены модели. Слишком маленький лимит может оборвать ответ.")}><input type="number" min={1024} max={openai?16000:32000} step={1024} value={values[openai?'openai_max_output_tokens':'max_output_tokens']} onChange={e=>change(openai?'openai_max_output_tokens':'max_output_tokens',+e.target.value)}/></Field><p className="muted">{tr("Фактические расходы смотрите у провайдера. Повторные платные запросы OpenAI автоматически не выполняются.")}</p></div>
  </div>}
 </>;
}

export function VoiceSettings({config,values,change,keys,setKey,save}:Props){
 const {busy,error,note,action,last}=useAction(save),[models,setModels]=useState<any[]>([]);
 const [text,setText]=useState('Every detail tells a story. Let’s take a closer look.'),[consent,setConsent]=useState(false),[audio,setAudio]=useState<any>(null);
 const voices=voiceList(values),[newVoice,setNewVoice]=useState(''),[previewVoice,setPreviewVoice]=useState('');
 useEffect(()=>{api('/montage/voice-models').then(r=>setModels(r.models||[])).catch(()=>{})},[]);
 const fallback=values.elevenlabs_voice_id||voices[0]?.id||'';
 // Voices are stored right away: the montage and batch renders read them from the server.
 const storeVoices=async(next:Voice[],main:string)=>{
  await api('/settings',{method:'PUT',body:JSON.stringify({values:{elevenlabs_voices:next,elevenlabs_voice_id:main}})});
  change('elevenlabs_voices',next);change('elevenlabs_voice_id',main);setAudio(null);
 };
 const addVoice=()=>action('voice-add',async()=>{
  const id=newVoice.trim();
  if(!/^[A-Za-z0-9_.:-]{1,180}$/.test(id))throw new Error(tr("Voice ID состоит из латинских букв и цифр, без пробелов"));
  if(voices.some(v=>v.id===id))throw new Error(tr("Этот голос уже в списке"));
  const r=await post('/settings/test-elevenlabs',{voice_id:id});
  setModels(r.models||[]);
  const name=(r.voice_verified&&r.voice?.name)||id;
  await storeVoices([...voices,{id,name:name.slice(0,100)}],fallback||id);
  setNewVoice('');
  return {note:r.voice_verified?tr("Голос «{0}» добавлен.",[name]):r.note};
 });
 const removeVoice=(v:Voice)=>{if(!confirm(tr("Убрать голос «{0}» из списка? В ElevenLabs он останется.",[v.name])))return;const next=voices.filter(x=>x.id!==v.id);action('voice-remove',async()=>{await storeVoices(next,fallback===v.id?next[0]?.id||'':fallback);return {note:tr("Голос убран из списка")}})};
 const makeMain=(v:Voice)=>action('voice-main',async()=>{await storeVoices(voices,v.id);return {note:tr("Основной голос: {0}",[v.name])}});
 return <>
  <div className="settings-row integration-settings"><div><h2>ElevenLabs</h2><p>{tr("Озвучка для монтажа и сценариев. Укажите API-ключ, добавьте один или несколько голосов и выберите модель. Используйте голоса с подходящими правами.")}</p><p>{tr("Test connection проверяет доступ к голосу и моделям, без генерации речи.")}</p><a className="text-link" href="https://elevenlabs.io/app/api/api-keys" target="_blank" rel="noreferrer">{tr("API-ключи ElevenLabs")}<ExternalLink size={13}/></a></div>
   <div className="panel settings-form">
    <Field label="ElevenLabs API key" hint={config.elevenlabs_key_connected?tr("Ключ сохранён на этом компьютере."):tr("Ключу нужны права на чтение голоса/моделей и Text to Speech.")}><input type="password" autoComplete="new-password" value={keys.elevenlabs_api_key||''} onChange={e=>setKey('elevenlabs_api_key',e.target.value)} placeholder={config.elevenlabs_key_connected?tr("Ключ сохранён · введите для замены"):tr("Вставьте ElevenLabs API key")}/></Field>
    <div className="voice-list-head"><span>{tr("Голоса")}</span><small>{voices.length?tr("Основной голос используется по умолчанию; остальные — запасные."):tr("Голосов пока нет.")}</small></div>
    {voices.length>0&&<ul className="voice-list">{voices.map(v=><li key={v.id} className={v.id===fallback?'main':''}>
     <div><strong>{v.name}</strong><small>{v.id}</small></div>
     {v.id===fallback?<span className="badge positive">{tr("Основной")}</span>:<Button size="sm" variant="ghost" disabled={!!busy} onClick={()=>makeMain(v)}>{tr("Сделать основным")}</Button>}
     <Button size="icon" variant="ghost" disabled={!!busy} aria-label={tr("Убрать голос {0}",[v.name])} onClick={()=>removeVoice(v)}><Trash2 size={14}/></Button>
    </li>)}</ul>}
    <div className="notice-box voice-hint"><AlertCircle size={15}/><span>{tr("Перед добавлением откройте голос на elevenlabs.io и нажмите «Add to My Voices» — в том же аккаунте, где создан API-ключ. Голос, которого нет в My Voices, ElevenLabs не найдёт.")} <a className="inline-link" href="https://elevenlabs.io/app/voice-lab" target="_blank" rel="noreferrer">{tr("Открыть My Voices")}</a></span></div>
    <div className="voice-add"><Field label={tr("Добавить голос · Voice ID")} hint={tr("Скопируйте ID голоса из ElevenLabs → My Voices.")}><input value={newVoice} onChange={e=>setNewVoice(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&newVoice.trim()){e.preventDefault();addVoice()}}} placeholder={tr("Например, 2HbD5Ppo0GFE4ojXPZjr")} spellCheck={false} autoComplete="off"/></Field><Button disabled={!!busy||!newVoice.trim()||(!config.elevenlabs_key_connected&&!keys.elevenlabs_api_key)} onClick={addVoice}>{busy==='voice-add'?<Loader2 size={14} className="spin"/>:<Plus size={14}/>}{tr("Проверить и добавить")}</Button></div>
    <Field label={tr("Модель озвучки")} hint={tr("Eleven v4 и v3 понимают эмоциональные теги вроде [excited].")}><Select value={values.elevenlabs_model} onChange={e=>{change('elevenlabs_model',e.target.value);setAudio(null)}}>{voiceModelOptions(models,values.elevenlabs_model).map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
    <Field label={tr("Лимит генераций ElevenLabs")} hint={tr("Накопительно использовано попыток: {0}. Одна проба — до 1200 символов; денежные расходы смотрите в ElevenLabs.",[config.integration_usage?.elevenlabs?.requests||0])}><input type="number" min={1} max={1000} step={1} value={values.elevenlabs_request_limit} onChange={e=>change('elevenlabs_request_limit',+e.target.value)}/></Field>
    <div className="button-row"><Button disabled={!!busy||!fallback} onClick={async()=>{const r=await action('connection',()=>post('/settings/test-elevenlabs'));if(r)setModels(r.models)}}>Test connection</Button><Button variant="ghost" disabled={!!busy||!config.elevenlabs_key_connected} onClick={()=>{if(confirm(tr("Удалить сохранённый ключ ElevenLabs?")))action('delete',()=>api('/settings',{method:'PUT',body:JSON.stringify({values:{},elevenlabs_api_key:''})}))}}>{tr("Удалить ключ")}</Button></div>
    {last!=='voice'&&<Result busy={busy} error={error} note={note}/>}
   </div>
  </div>
  <div className="settings-row integration-settings"><div><h2>{tr("Проба голоса")}</h2><p>{tr("Создайте короткую озвучку и прослушайте результат. Генерация расходует лимит ElevenLabs. Повтор того же текста с тем же голосом и моделью использует кэш.")}</p></div>
   <div className="panel settings-form">{voices.length>1&&<Field label={tr("Голос")}><Select value={previewVoice||fallback} onChange={e=>{setPreviewVoice(e.target.value);setAudio(null)}}>{voices.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}</Select></Field>}<Field label={tr("Текст для озвучки")} hint={tr("{0} / 1200 символов",[text.length])}><textarea maxLength={1200} rows={4} value={text} onChange={e=>{setText(e.target.value);setAudio(null);setConsent(false)}}/></Field>
    <label className="check-row"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>{tr("Разрешаю отправить этот текст в ElevenLabs и выполнить платную генерацию по моему тарифу.")}</label>
    <Button disabled={!!busy||!consent||!text.trim()||!fallback} onClick={async()=>{const r=await action('voice',()=>post('/integrations/voice-preview',{consent:true,text,voice_id:previewVoice||fallback}));if(r)setAudio(r)}}>{busy==='voice'?<Loader2 size={14} className="spin"/>:null}{tr("Создать пробу голоса")}</Button>
    {last==='voice'&&<Result busy={busy} error={error} note=""/>}
    {audio&&<div className="voice-result"><audio controls src={audio.url}/><p>{audio.duration.toFixed(1)} {tr("с ·")} {audio.cached?tr("Из кэша"):tr("Новая озвучка")}</p><a href={audio.url} download="voice-preview.mp3" className="text-link">{tr("Скачать MP3")}</a></div>}
   </div>
  </div>
  <VoxCPMSettings/>
  <div className="settings-row integration-settings"><div><h2>{tr("Eleven Music · замена музыки")}</h2><p>{tr("Используется прямо в Generate Reel для одного или выбранной пачки клипов. На каждый клип создаётся самостоятельная инструментальная композиция по настроению и темпу.")}</p><p>{tr("Нужен доступ Music Generation в ключе ElevenLabs и подходящий платный тариф. TTS и музыка — разные возможности одного сервиса.")}</p><a className="text-link" href="https://elevenlabs.io/music-terms" target="_blank" rel="noreferrer">{tr("Условия Eleven Music")}<ExternalLink size={13}/></a></div>
   <div className="panel settings-form"><Field label={tr("Модель музыки")}><Select value={values.music_model} onChange={e=>change('music_model',e.target.value)}>{['music_v2_5','music_v2','music_v1'].map(model=><option key={model}>{model}</option>)}</Select></Field>
    <Field label={tr("Лимит запросов музыки")} hint={tr("Уже попыток: {0}. Один клип — до одного нового запроса музыки.",[config.integration_usage?.music?.requests||0])}><input type="number" min={1} max={1000} step={1} value={values.music_request_limit} onChange={e=>change('music_request_limit',+e.target.value)}/></Field>
    <Field label={tr("Лимит заказанной музыки, секунд")} hint={tr("Уже заказано: {0} с. Например, 50 роликов по 30 секунд — около 1500 секунд музыки. Это накопительный лимит, не денежный бюджет.",[Math.ceil(config.integration_usage?.music?.seconds||0)])}><input type="number" min={3} max={100000} step={1} value={values.music_seconds_limit} onChange={e=>change('music_seconds_limit',+e.target.value)}/></Field>
    <p className="muted">{tr("Для 50 переозвучек также увеличьте лимит генераций голоса выше с учётом уже использованных запросов. Предварительная проверка остановит пачку, если лимитов недостаточно.")}</p>
   </div>
  </div>
 </>;
}

export function AuthorPilotSettings({config,save}:{config:any;save:Props['save']}){
 const {busy,error,note,action}=useAction(save),[clips,setClips]=useState<Clip[]>([]),[clipId,setClipId]=useState('');
 const [consent,setConsent]=useState(false),[draft,setDraft]=useState<any>(null),[text,setText]=useState(''),[audio,setAudio]=useState<any>(null),[loadError,setLoadError]=useState('');
 useEffect(()=>{Promise.all([api<Clip[]>('/clips'),api('/integrations/author-pilot')]).then(([items,last])=>{const available=items.filter(c=>c.end-c.start<=90);setClips(available);const pilot=last.pilot;if(pilot&&available.some(c=>c.id===pilot.clip_id)){setClipId(pilot.clip_id);setDraft(pilot);setText(pilot.script);setAudio(pilot.voice||null)}else setClipId(available[0]?.id||'')}).catch(e=>setLoadError(e.message))},[]);
 return <div className="settings-row integration-settings"><div><h2>{tr("Авторский сценарий · проба")}</h2><p>{tr("Выберите один клип до 90 секунд. OpenAI получит шесть кадров и доступную транскрипцию, затем предложит самостоятельный английский сценарий.")}</p><p>{tr("Это черновик для проверки фактов. Исходный клип сохраняется; новый MP4 и публикация здесь не создаются.")}</p><p>{tr("После проверки текста можно получить озвучку ElevenLabs. Обе генерации используют заданные лимиты.")}</p></div>
  <div className="panel settings-form">
   <Field label={tr("Фрагмент из библиотеки")}><Select value={clipId} onChange={e=>{setClipId(e.target.value);setDraft(null);setText('');setAudio(null);setConsent(false)}}>{clips.map(c=><option key={c.id} value={c.id}>{c.title} · {(c.end-c.start).toFixed(0)} {tr("с")}</option>)}</Select></Field>
   {loadError&&<p role="alert" className="inline-error">{loadError}</p>}{!clips.length&&!loadError&&<p className="muted">{tr("Добавьте в библиотеку клип до 90 секунд из скачанного исходника.")}</p>}
   {!config.openai_key_connected&&<p className="muted">{tr("Сначала сохраните ключ и модель OpenAI на вкладке «AI и модели».")}</p>}
   <label className="check-row"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>{tr("Разрешаю отправить кадры и транскрипцию в OpenAI, а текст при озвучке — в ElevenLabs. Запросы оплачиваются по моим тарифам.")}</label>
   <Button disabled={!!busy||!consent||!clipId} onClick={async()=>{const r=await action('script',()=>post('/integrations/author-pilot',{consent:true,clip_id:clipId}));if(r){setDraft(r);setText(r.script);setAudio(null)}}}>{busy==='script'?<Loader2 size={14} className="spin"/>:null}{tr("Создать сценарий OpenAI")}</Button>
   <Result busy={busy} error={error} note={note}/>
   {draft&&<div className="pilot-result"><h3>{draft.title}</h3><span className="badge">{tr("Нужна проверка")}</span><div className="pilot-observations">{draft.observations.map((o:any,i:number)=><div key={i}><strong>{o.timestamp.toFixed(2)} {tr("с")}</strong><p>{o.visible_detail}</p>{o.interpretation&&<p className="muted">{tr("Интерпретация:")} {o.interpretation}</p>}</div>)}</div>{draft.warnings.map((w:string,i:number)=><p className="muted" key={i}>{w}</p>)}
    <Field label={tr("Английский сценарий")} hint={tr("{0} / 1200 символов. Проверьте факты и произношение названий.",[text.length])}><textarea rows={8} maxLength={1200} value={text} onChange={e=>{setText(e.target.value);setAudio(null)}}/></Field>
    <Button disabled={!!busy||!consent||!text.trim()||!config.elevenlabs_key_connected} onClick={async()=>{const r=await action('voice',()=>post('/integrations/voice-preview',{consent:true,text}));if(r)setAudio(r)}}>{tr("Озвучить сценарий ElevenLabs")}</Button>
    {!config.elevenlabs_key_connected&&<p className="muted">{tr("Ключ и Voice ID добавляются на вкладке «Озвучка».")}</p>}
    {audio&&<div className="voice-result"><audio controls src={audio.url}/><a href={audio.url} download="commentary-preview.mp3" className="text-link">{tr("Скачать озвучку MP3")}</a></div>}
   </div>}
  </div>
 </div>;
}
