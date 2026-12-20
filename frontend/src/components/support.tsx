import React,{useEffect,useId,useRef,useState} from 'react';
import {Bug,Check,ChevronDown,Copy,Lightbulb,Loader2,MessageCircleQuestion,MessagesSquare,Send} from 'lucide-react';
import {tr,useLang} from '../i18n';
import {api,post} from '../lib';
import {Button} from './ui/button';
import {CloseButton} from './ui/close-button';

// Support menu in the top bar: question, idea, bug report. The app's server relays the message to the
// shorts-factory.xyz Worker, which posts it to the author's Telegram (backend/feedback.py).
export type SupportKind='support'|'idea'|'bug';
type Draft={subject:string;message:string;steps:string};
const EMPTY:Draft={subject:'',message:'',steps:''};
const CONTACT_KEY='vds-support-contact';
const draftKey=(kind:SupportKind)=>'vds-support-draft-'+kind;

const ITEMS=():{kind:SupportKind;label:string;hint:string;Icon:typeof Bug}[]=>[
 {kind:'support',label:tr("Написать в поддержку"),hint:tr("Вопрос о работе программы"),Icon:MessageCircleQuestion},
 {kind:'idea',label:tr("Предложить идею"),hint:tr("Что добавить или улучшить"),Icon:Lightbulb},
 {kind:'bug',label:tr("Сообщить об ошибке"),hint:tr("Что-то работает не так"),Icon:Bug},
];

export function SupportMenu(){
 const [open,setOpen]=useState(false);
 const [dialog,setDialog]=useState<SupportKind|null>(null);
 const box=useRef<HTMLDivElement>(null);
 const pill=useRef<HTMLButtonElement>(null);
 const menu=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  if(!open)return;
  const close=(e:MouseEvent)=>{if(!box.current?.contains(e.target as Node))setOpen(false)};
  document.addEventListener('mousedown',close);
  menu.current?.querySelector<HTMLButtonElement>('button')?.focus();
  return()=>document.removeEventListener('mousedown',close);
 },[open]);
 const keys=(e:React.KeyboardEvent)=>{
  const items=Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('button')||[]);
  const at=items.indexOf(document.activeElement as HTMLButtonElement);
  if(e.key==='Escape'){e.preventDefault();setOpen(false);pill.current?.focus()}
  else if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();items[(at+(e.key==='ArrowDown'?1:-1)+items.length)%items.length]?.focus()}
  else if(e.key==='Home'||e.key==='End'){e.preventDefault();items[e.key==='Home'?0:items.length-1]?.focus()}
  else if(e.key==='Tab')setOpen(false);
 };
 return <div className="support-menu" ref={box}>
  <button ref={pill} type="button" className="support-pill" onClick={()=>setOpen(!open)} aria-expanded={open} aria-haspopup="menu" aria-label={tr("Поддержка")} title={tr("Поддержка")}>
   <MessagesSquare size={15} aria-hidden="true"/><span>{tr("Поддержка")}</span><ChevronDown size={13} className={open?'lang-chevron open':'lang-chevron'} aria-hidden="true"/>
  </button>
  {open&&<div ref={menu} className="server-menu support-dropdown" role="menu" aria-label={tr("Поддержка")} onKeyDown={keys}>
   {ITEMS().map(({kind,label,hint,Icon})=><button key={kind} type="button" role="menuitem" onClick={()=>{setOpen(false);setDialog(kind)}}>
    <Icon size={16} aria-hidden="true"/><span><b>{label}</b><small>{hint}</small></span>
   </button>)}
  </div>}
  {/* Closing the modal returns focus to the menu item it came from, which no longer exists: focus the pill after that. */}
  {dialog&&<SupportDialog kind={dialog} onClose={()=>{setDialog(null);requestAnimationFrame(()=>pill.current?.focus())}}/>}
 </div>;
}

function read<T>(storage:Storage,key:string,fallback:T):T{try{const v=storage.getItem(key);return v?{...fallback,...JSON.parse(v)}:fallback}catch{return fallback}}

// Field wording per kind: «steps» is the second, optional text box.
const COPY=(kind:SupportKind)=>({
 support:{title:tr("Написать в поддержку"),subject:tr("Тема"),subjectHint:tr("Например: экспорт в 4K"),message:tr("Вопрос"),messageHint:tr("Что вы хотите сделать и что получается сейчас"),steps:tr("Что уже пробовали"),stepsHint:tr("Например: перезапустил программу"),send:tr("Отправить вопрос")},
 idea:{title:tr("Предложить идею"),subject:tr("Идея в двух словах"),subjectHint:tr("Например: пакетная озвучка"),message:tr("Описание"),messageHint:tr("Как это должно работать"),steps:tr("Зачем это нужно"),stepsHint:tr("Какую задачу это решит"),send:tr("Отправить идею")},
 bug:{title:tr("Сообщить об ошибке"),subject:tr("Где ошибка"),subjectHint:tr("Например: Монтаж → AI-озвучка"),message:tr("Что пошло не так"),messageHint:tr("Что вы ожидали и что произошло на самом деле"),steps:tr("Как повторить"),stepsHint:tr("1. Открыть… 2. Нажать… 3. Увидеть…"),send:tr("Отправить отчёт")},
})[kind];

export function SupportDialog({kind,onClose}:{kind:SupportKind;onClose:()=>void}){
 const id=useId();
 const lang=useLang();
 const copy=COPY(kind);
 const ref=useRef<HTMLDialogElement>(null);
 const [draft,setDraft]=useState<Draft>(()=>read(sessionStorage,draftKey(kind),EMPTY));
 const [contact,setContact]=useState(()=>{try{return localStorage.getItem(CONTACT_KEY)||''}catch{return ''}});
 const [attach,setAttach]=useState(kind==='bug');
 const [preview,setPreview]=useState<string|null>(null);
 const [showPreview,setShowPreview]=useState(false);
 const [sending,setSending]=useState(false);
 const [error,setError]=useState(''),[messageError,setMessageError]=useState('');
 const messageRef=useRef<HTMLTextAreaElement>(null);
 const [copied,setCopied]=useState(false);
 const [reference,setReference]=useState('');
 // React's autoFocus runs before showModal(), which then moves focus to the close button: focus the first field after it.
 useEffect(()=>{const d=ref.current;d?.showModal();d?.querySelector<HTMLElement>('input,textarea')?.focus();return()=>d?.close()},[]);
 useEffect(()=>{if(!reference)try{sessionStorage.setItem(draftKey(kind),JSON.stringify(draft))}catch{}},[draft,kind,reference]);
 useEffect(()=>{if(attach&&preview==null)api<{text:string}>('/feedback/diagnostics').then(r=>setPreview(r.text)).catch(()=>setPreview(''))},[attach,preview]);
 const change=(key:keyof Draft)=>(e:React.ChangeEvent<HTMLInputElement|HTMLTextAreaElement>)=>{setDraft({...draft,[key]:e.target.value});setError('');if(key==='message')setMessageError('')};
 const ready=draft.message.trim().length>=5;
 const close=()=>{if(!sending)onClose()};
 // A drag that starts in a text box and ends on the backdrop is not a backdrop click.
 const pressed=useRef(false);
 const plain=()=>[copy.title,draft.subject.trim(),draft.message.trim(),draft.steps.trim()&&`${copy.steps}:\n${draft.steps.trim()}`,contact.trim()&&`${tr("Контакт")}: ${contact.trim()}`,attach&&preview].filter(Boolean).join('\n\n');
 const copyText=async()=>{try{await navigator.clipboard.writeText(plain());setCopied(true);setTimeout(()=>setCopied(false),1800)}catch{}};
 const submit=async(e:React.FormEvent)=>{
  e.preventDefault();
  if(sending)return;
  if(!ready){setMessageError(tr("Опишите вопрос хотя бы парой слов."));messageRef.current?.focus();return}
  setSending(true);setError('');
  try{
   try{localStorage.setItem(CONTACT_KEY,contact.trim())}catch{}
   const result=await post('/feedback',{kind,subject:draft.subject,message:draft.message,steps:draft.steps,contact,diagnostics:attach,language:lang});
   try{sessionStorage.removeItem(draftKey(kind))}catch{}
   setReference(result.reference);
  }catch(err:any){setError(err.message||tr("Не удалось отправить сообщение."))}
  finally{setSending(false)}
 };
 return <dialog ref={ref} className="support-dialog" aria-labelledby={id+'-title'} onCancel={e=>{e.preventDefault();close()}} onMouseDown={e=>{pressed.current=e.target===ref.current}} onClick={e=>{if(e.target===ref.current&&pressed.current)close()}}>
  <div className="modal-title"><h2 id={id+'-title'}>{copy.title}</h2><CloseButton disabled={sending} onClick={close}/></div>
  {reference?<div className="modal-body support-done">
   <span className="support-done-mark" aria-hidden="true"><Check size={22}/></span>
   <h3 id={id+'-done'}>{tr("Сообщение у автора")}</h3>
   <p id={id+'-done-text'}>{tr("Номер обращения: {0}.",['#'+reference])} {contact.trim()?tr("Ответ придёт на {0}.",[contact.trim()]):tr("Контакт не указан, поэтому автор не сможет ответить.")}</p>
   <div className="modal-actions"><Button variant="default" autoFocus aria-describedby={id+'-done '+id+'-done-text'} onClick={onClose}>{tr("Готово")}</Button></div>
  </div>:<form className="modal-body support-form" onSubmit={submit} noValidate>
   <label className="field"><span>{copy.subject} <i>{tr("необязательно")}</i></span><input value={draft.subject} onChange={change('subject')} maxLength={120} placeholder={copy.subjectHint}/></label>
   <label className="field"><span>{copy.message}</span><textarea ref={messageRef} value={draft.message} onChange={change('message')} maxLength={4000} rows={4} placeholder={copy.messageHint} required aria-required="true" aria-invalid={!!messageError} aria-describedby={id+'-message-error'}/><small id={id+'-message-error'} className="inline-error voxcpm-message">{messageError}</small></label>
   <label className="field"><span>{copy.steps} {kind!=='bug'&&<i>{tr("необязательно")}</i>}</span><textarea value={draft.steps} onChange={change('steps')} maxLength={4000} rows={3} placeholder={copy.stepsHint}/></label>
   <label className="field"><span>{tr("Куда ответить")} <i>{tr("необязательно")}</i></span><input value={contact} onChange={e=>setContact(e.target.value)} maxLength={120} placeholder={tr("@telegram или email")} autoComplete="email" aria-describedby={id+'-contact'}/><small id={id+'-contact'}>{tr("Без контакта автор прочитает сообщение, но не сможет ответить.")}</small></label>
   <div className="support-diagnostics">
    <label className="check-row"><input type="checkbox" checked={attach} onChange={e=>setAttach(e.target.checked)}/>{tr("Приложить сведения о системе")}</label>
    {attach&&<button type="button" className="text-link" aria-expanded={showPreview} aria-controls={id+'-preview'} onClick={()=>setShowPreview(!showPreview)}>{showPreview?tr("Скрыть"):tr("Что будет отправлено")}</button>}
   </div>
   {attach&&showPreview&&<pre id={id+'-preview'} className="support-preview" tabIndex={0}>{preview==null?tr("Собираем сведения…"):preview||tr("Сведения о системе недоступны. Сообщение уйдёт без них.")}</pre>}
   <p className="support-privacy">{tr("Сообщение уйдёт автору программы в Telegram через сайт shorts-factory.xyz. Видео, проекты и API-ключи не отправляются.")}</p>
   <div className="inline-error support-error" role="alert">{error&&<><span>{error}</span><Button type="button" size="sm" onClick={copyText}>{copied?<Check size={14} aria-hidden="true"/>:<Copy size={14} aria-hidden="true"/>}{copied?tr("Скопировано"):tr("Скопировать текст")}</Button></>}</div>
   <div className="modal-actions"><Button type="button" disabled={sending} onClick={close}>{tr("Отмена")}</Button><Button type="submit" variant="default" disabled={sending}>{sending?<Loader2 className="spin" size={15} aria-hidden="true"/>:<Send size={15} aria-hidden="true"/>}{sending?tr("Отправляем…"):copy.send}</Button></div>
  </form>}
 </dialog>;
}
