// Window buttons for the frameless macOS app (minimise, full screen, close) and the drag area.
// They exist only inside the desktop app: in a browser tab the page renders nothing here.
import {useEffect} from 'react';
import {Minus,Maximize2,X} from 'lucide-react';
import {tr} from '../i18n';

type Bridge={postMessage:(body:{action:string;dark?:boolean})=>void};
const bridge=():Bridge|null=>(window as any).webkit?.messageHandlers?.windowControls??null;
export const isFrameless=()=>!!(window as any).__factoryFrameless&&!!bridge();
const send=(action:string,extra:Record<string,unknown>={})=>bridge()?.postMessage({action,...extra});

// Anything a person can click, type in or select never starts a window drag.
const INTERACTIVE='button,a,input,select,textarea,label,summary,[role=button],[role=menu],[role=menuitem],[role=tab],[role=switch],[contenteditable=""],[contenteditable=true],.no-drag';

export function WindowControls(){
 useEffect(()=>{
  if(!isFrameless())return;
  // Drag the window by the top bar and the sidebar header, like a native title bar.
  const down=(e:MouseEvent)=>{
   if(e.button!==0)return;
   const target=e.target as HTMLElement|null;
   if(!target?.closest('[data-drag-region]')||target.closest(INTERACTIVE))return;
   if(e.detail===2){send('doubleClick');return}
   send('drag');
  };
  document.addEventListener('mousedown',down);
  // The window chrome (shadow tint, overscroll, menus) follows the app theme.
  const root=document.documentElement;
  const theme=()=>send('theme',{dark:root.dataset.theme!=='light'});
  theme();
  const observer=new MutationObserver(theme);
  observer.observe(root,{attributes:true,attributeFilter:['data-theme']});
  return()=>{document.removeEventListener('mousedown',down);observer.disconnect()};
 },[]);
 if(!isFrameless())return null;
 return <div className="window-controls" role="group" aria-label={tr("Окно приложения")}>
  <button type="button" onClick={()=>send('minimize')} aria-label={tr("Свернуть")} title={tr("Свернуть")}><Minus size={15} aria-hidden="true"/></button>
  <button type="button" onClick={()=>send('fullscreen')} aria-label={tr("Во весь экран")} title={tr("Во весь экран")}><Maximize2 size={14} aria-hidden="true"/></button>
  <button type="button" className="close" onClick={()=>send('close')} aria-label={tr("Закрыть окно")} title={tr("Закрыть окно")}><X size={16} aria-hidden="true"/></button>
 </div>;
}
