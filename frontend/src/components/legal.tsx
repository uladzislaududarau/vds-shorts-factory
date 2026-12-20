import {useEffect,useRef,useState,createContext,useContext,type ReactNode} from 'react';
import {ChevronRight} from 'lucide-react';
import {api,post} from '../lib';
import {Button} from './ui/button';
import {CloseButton} from './ui/close-button';
import {WindowControls} from './window-controls';
import {getLegalDocuments,LANGUAGES,setLang,tr,useLang,type Lang} from '../i18n';
import './legal.css';

const revision='1.0';
type Doc=keyof ReturnType<typeof getLegalDocuments>;
type Acceptance={revision:string;accepted_at:number|null};
const Accepted=createContext<Acceptance|null>(null);
const titles=(key:Doc)=>getLegalDocuments()[key].split('\n')[0].slice(2);
const youtubeTerms='https://www.youtube.com/t/terms';

export function YouTubeRights({download,confirmed,disabled,onChange}:{download:boolean;confirmed:boolean;disabled:boolean;onChange:(value:boolean)=>void}){
 const [before,after]=tr("Проверьте {0}. Если сомневаетесь, выберите исходник во вкладке «Файлы».").split('{0}');
 return <div className="youtube-rights">
  <p>{download&&tr("Право на видео не всегда даёт право скачать его этим способом.")+' '}{before}<a href={youtubeTerms} target="_blank" rel="noopener noreferrer">{tr("условия YouTube")}</a>{after}</p>
  <label className="check-row"><input type="checkbox" checked={confirmed} disabled={disabled} onChange={e=>onChange(e.target.checked)}/>{download?tr("Я подтверждаю, что вправе скачать и обработать это видео выбранным способом. Я получил все необходимые разрешения и отвечаю за свои действия."):tr("Я подтверждаю, что вправе использовать эту ссылку и передать её для облачного анализа.")}</label>
 </div>;
}

// These local files contain only headings, paragraphs and https/mailto links. Never render raw HTML.
function paragraph(text:string){
 return text.split(/(\[[^\]]+\]\((?:https:\/\/|mailto:)[^)]+\))/g).map((part,i)=>{
  const link=part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
  return link?<a key={i} href={link[2]} target="_blank" rel="noopener noreferrer">{link[1]}</a>:part;
 });
}

function Reader({name,close}:{name:Doc;close:()=>void}){
 const ref=useRef<HTMLDialogElement>(null);
 useEffect(()=>{const dialog=ref.current!;dialog.showModal();return()=>dialog.close()},[]);
 const documents=getLegalDocuments();
 const {terms,limits}=documents;
 const content=name==='terms'?terms+'\n\n'+limits.replace(/^# /,'## '):documents[name];
 return <dialog className="legal-reader" ref={ref} aria-labelledby="legal-title" onCancel={e=>{e.preventDefault();e.stopPropagation();close()}}>
  <div className="modal-title"><h2 id="legal-title">{titles(name)}</h2><CloseButton onClick={close} /></div>
  <article className="modal-body"><small>{tr("Редакция {0}",[revision])}</small>
   {content.trim().split(/\n+/).slice(1).map((s,i)=>s.startsWith('## ')?<h3 key={i}>{s.slice(3)}</h3>:<p key={i}>{paragraph(s)}</p>)}
   <div className="modal-actions"><Button onClick={close}>{tr("Закрыть")}</Button></div>
  </article>
 </dialog>;
}

export function LegalLinks(){
 const [name,setName]=useState<Doc|null>(null);
 const accepted=useContext(Accepted);
 const lang=useLang(),documents=getLegalDocuments();
 return <div className={accepted?'legal-about':'legal-docs'}>
  {(Object.keys(documents) as Doc[]).map(key=><button type="button" key={key} onClick={()=>setName(key)}>{titles(key)}{!accepted&&<ChevronRight size={16} aria-hidden/>}</button>)}
  {accepted?.accepted_at&&<small>{tr("Редакция {0} принята {1}",[accepted.revision,new Date(accepted.accepted_at*1000).toLocaleDateString(lang)])}</small>}
  {name&&<Reader name={name} close={()=>setName(null)}/>}
 </div>;
}

export function LegalGate({children}:{children:ReactNode}){
 const [status,setStatus]=useState<Acceptance|null>(null);
 const [checked,check]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[declined,decline]=useState(false);
 const dialog=useRef<HTMLDialogElement>(null);
 const lang=useLang();
 const pending=!!status&&!status.accepted_at;
 const load=()=>{setError('');api<Acceptance>('/legal').then(setStatus).catch(()=>setError('Не удалось проверить условия. Проверьте подключение к локальному серверу.'))};
 useEffect(()=>{load()},[]);
 useEffect(()=>{const el=dialog.current;if(el){el.showModal();el.querySelector('h2')?.focus({preventScroll:true});return()=>el.close()}},[pending]);
 if(!status||status.revision!==revision)return <main className="session-required"><div role="status">{status?tr("Обновите приложение для просмотра новой редакции условий."):error?tr(error):tr("Запуск…")}{error&&<Button onClick={load}>{tr("Повторить")}</Button>}</div></main>;
 if(status.accepted_at)return <Accepted.Provider value={status}>{children}</Accepted.Provider>;
 const refuse=()=>{if(!busy){check(false);decline(true);setError('')}};
 const accept=async()=>{
  if(!checked||busy)return;
  setBusy(true);setError('');
  try{setStatus(await post('/legal',{revision,accepted:true}))}
  catch{setError('Условия не сохранены. Повторите попытку или перезапустите приложение.')}
  finally{setBusy(false)}
 };
 return <div className="legal-screen">
  <dialog className="legal-first" ref={dialog} aria-labelledby="legal-first-title" onCancel={e=>{e.preventDefault();refuse()}}>
   <div className="modal-title" data-drag-region><img src="/brand/favicon-64.png" width={34} height={34} alt=""/><h2 id="legal-first-title" tabIndex={-1}>{tr("Перед началом работы")}</h2>
    <select className="legal-language" aria-label={tr("Язык интерфейса")} value={lang} disabled={busy}
     onChange={e=>{check(false);setLang(e.target.value as Lang).catch(()=>setError("Условия не сохранены. Повторите попытку или перезапустите приложение."))}}>
     {LANGUAGES.map(l=><option key={l.id} lang={l.id} value={l.id}>{l.label}</option>)}
    </select>
    <WindowControls/></div>
   <div className="modal-body">
    <p>{tr("VDS Shorts Factory — бесплатная программа с открытым исходным кодом под лицензией MIT.")}</p>
    <p>{tr("Вы отвечаете за то, как получаете, обрабатываете и публикуете материалы. Проверьте права на видео, музыку, изображение и голос других людей.")}</p>
    <p className="legal-note">{tr("После принятия условий приложение проверяет новости на GitHub. Проверку можно отключить в настройках. Облачные сервисы получают выбранные материалы и могут взимать плату.")}</p>
    <LegalLinks/>
    {declined?<><p role="status">{tr("Условия не приняты. Можно закрыть приложение или вернуться к условиям.")}</p><div className="modal-actions"><Button onClick={()=>decline(false)}>{tr("Вернуться к условиям")}</Button></div></>:<>
     <label className="check-row"><input type="checkbox" checked={checked} disabled={busy} onChange={e=>check(e.target.checked)}/>{tr("Я принимаю условия использования и политику конфиденциальности VDS Shorts Factory.")}</label>
     {error&&<p role="alert">{tr(error)}</p>}
     <div className="modal-actions"><Button disabled={busy} onClick={refuse}>{tr("Не принимаю")}</Button><Button variant="default" disabled={!checked||busy} onClick={accept}>{tr("Принять и продолжить")}</Button></div>
    </>}
   </div>
  </dialog>
 </div>;
}
