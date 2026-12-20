import {useEffect,useRef,useState} from 'react';
import {Bell,ArrowUpRight} from 'lucide-react';
import {tr,useLang} from '../i18n';
import {api,post} from '../lib';
import {Button} from './ui/button';
import {CloseButton} from './ui/close-button';

// News from the author (backend/news.py). Every news lands in the bell in the top bar; one with style «popup» also
// jumps out as a window until it is closed. «read» is remembered by the server, so a closed pop-up never returns.
type Texts=Record<string,string>;
export type NewsItem={id:string;style:'notice'|'popup';title:Texts;text:Texts;link:string;link_label:Texts;read:boolean};
const EVERY=10*60*1000;

export function useNews(enabled?:boolean){
 const [items,setItems]=useState<NewsItem[]>([]);
 useEffect(()=>{
  if(!enabled){setItems([]);return}
  let alive=true;
  // A fresh answer must not bring back what was just marked as read here.
  const load=()=>api('/news').then((r:{items:NewsItem[]})=>{if(alive)setItems(r.items)}).catch(()=>{});
  load();
  const id=setInterval(load,EVERY);
  return()=>{alive=false;clearInterval(id)};
 },[enabled]);
 const markRead=(ids:string[])=>{
  if(!ids.length)return;
  setItems(list=>list.map(i=>ids.includes(i.id)?{...i,read:true}:i));
  ids.forEach(id=>post(`/news/${encodeURIComponent(id)}/seen`).catch(()=>{}));
 };
 return {items,markRead};
}

const pick=(texts:Texts,lang:string)=>texts[lang]||texts.en||texts.ru||Object.values(texts)[0]||'';

export function NewsBell({items,markRead}:ReturnType<typeof useNews>){
 const lang=useLang();
 const [open,setOpen]=useState(false),[fresh,setFresh]=useState<string[]>([]);
 const box=useRef<HTMLDivElement>(null),button=useRef<HTMLButtonElement>(null);
 const unread=items.filter(i=>!i.read);
 useEffect(()=>{
  if(!open)return;
  const close=(e:MouseEvent)=>{if(!box.current?.contains(e.target as Node))setOpen(false)};
  const keys=(e:KeyboardEvent)=>{if(e.key==='Escape'){setOpen(false);button.current?.focus()}};
  document.addEventListener('mousedown',close);document.addEventListener('keydown',keys);
  return()=>{document.removeEventListener('mousedown',close);document.removeEventListener('keydown',keys)};
 },[open]);
 const label=unread.length?tr("Уведомления: есть новые"):tr("Уведомления");
 return <div className="news-bell" ref={box}>
  <button ref={button} type="button" className="bell-button" onClick={()=>{if(!open){setFresh(unread.map(i=>i.id));markRead(unread.map(i=>i.id))}setOpen(!open)}} aria-expanded={open} aria-label={label} title={tr("Уведомления")}>
   <Bell size={17} aria-hidden="true"/>{unread.length>0&&<i className="bell-dot" aria-hidden="true"/>}
  </button>
  {open&&<div className="server-menu news-menu" role="region" aria-label={tr("Уведомления")}>
   {items.length?items.map(item=><article key={item.id} className={fresh.includes(item.id)?'unread':''}>
    <h3>{pick(item.title,lang)}</h3>
    <p>{pick(item.text,lang)}</p>
    {item.link&&<a className="news-link" href={item.link} target="_blank" rel="noopener noreferrer">{pick(item.link_label,lang)||tr("Подробнее")}<ArrowUpRight size={13} aria-hidden="true"/></a>}
   </article>):<p className="news-empty">{tr("Новостей пока нет")}</p>}
  </div>}
 </div>;
}

// A pop-up never covers a dialog the user is working in: it waits until that one is closed.
export function NewsPopup({items,markRead}:ReturnType<typeof useNews>){
 const lang=useLang();
 const item=items.find(i=>i.style==='popup'&&!i.read);
 if(!item)return null;
 const close=()=>markRead([item.id]);
 const link=item.link&&<Button asChild variant="default" size="sm"><a href={item.link} target="_blank" rel="noopener noreferrer" onClick={close}>{pick(item.link_label,lang)||tr("Подробнее")}<ArrowUpRight size={14} aria-hidden="true"/></a></Button>;
 return <PopupWindow key={item.id} title={pick(item.title,lang)} onClose={close}>
  <p className="news-text">{pick(item.text,lang)}</p>
  <div className="news-actions">{link}<Button size="sm" variant={link?'secondary':'default'} onClick={close}>{tr("Понятно")}</Button></div>
 </PopupWindow>;
}

function PopupWindow({title,children,onClose}:{title:string;children:React.ReactNode;onClose:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null),body=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  const open=()=>{const el=dialog.current;if(el&&!el.open&&!document.querySelector('dialog[open]')){el.showModal();body.current?.focus({preventScroll:true})}};
  open();
  const id=setInterval(open,2000);
  return()=>{clearInterval(id);dialog.current?.close()};
 },[]);
 // Focus starts on the text, not on the close button, so no focus ring is drawn around the cross when the window opens.
 return <dialog ref={dialog} className="news-dialog" aria-label={title} onCancel={e=>{e.preventDefault();onClose()}}>
  <div className="modal-title"><h2>{title}</h2><CloseButton onClick={onClose}/></div>
  <div className="modal-body" ref={body} tabIndex={-1}>{children}</div>
 </dialog>;
}
