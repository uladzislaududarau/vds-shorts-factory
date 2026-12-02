import {useEffect,useState} from 'react';
import {Monitor,Sun,Moon} from 'lucide-react';
import {tr} from '../i18n';

const modes=[['system','Системная тема',Monitor],['light','Светлая тема',Sun],['dark','Тёмная тема',Moon]] as const;
export function ThemeSwitch(){
 const [choice,choose]=useState(()=>document.documentElement.dataset.preference||'system');
 useEffect(()=>{
  const media=matchMedia('(prefers-color-scheme: dark)');
  const apply=()=>{
   const root=document.documentElement;
   root.dataset.preference=choice;
   root.dataset.theme=choice==='system'?(media.matches?'dark':'light'):choice;
   document.querySelector('meta[name=theme-color]')?.setAttribute('content',root.dataset.theme==='dark'?'#181b1e':'#dce0e3');
  };
  apply();try{localStorage.setItem('factory-theme',choice)}catch{}
  media.addEventListener('change',apply);
  return()=>media.removeEventListener('change',apply);
 },[choice]);
 return <div className="instrument-switch theme-switch">{modes.map(([id,label,Icon])=><button key={id} type="button" aria-pressed={choice===id} aria-label={tr(label)} title={tr(label)} onClick={()=>choose(id)}><Icon size={16}/></button>)}</div>;
}
