import {tr} from '../i18n';
import {LegalLinks} from './legal';
import {ArrowUpRight} from 'lucide-react';

const SITE='https://shorts-factory.xyz';
const REPO='https://github.com/uladzislaududarau/vds-shorts-factory';

type Doctor={app_version?:string;system?:string;limits?:string[];[key:string]:unknown}|null;

// Settings → «О программе»: what the app is, its version and author, then the diagnostics that used to have
// their own tab. Links open in the browser (the desktop app hands http(s) links to macOS).
export function AboutSettings({doctor,news,onNews}:{doctor:Doctor;news:boolean;onNews:(value:boolean)=>void}){
 const rows=doctor?Object.entries(doctor).filter(([,v])=>typeof v==='string'||typeof v==='number'||typeof v==='boolean'):[];
 const links=[[SITE,tr("Сайт программы")],[REPO,tr("Исходный код на GitHub")],[REPO+'/blob/main/THIRD_PARTY_NOTICES.md',tr("Лицензии сторонних компонентов")]];
 return <>
  <div className="settings-row">
   <div><h2>{tr("О программе")}</h2><p>{tr("Из длинного видео — в моменты, которые хочется досмотреть.")}</p><p>{tr("Бесплатная программа с открытым исходным кодом.")}</p></div>
   <div className="panel settings-form about-panel">
    <div className="about-head">
     <img src="/brand/mark-1024.png" alt="" width="48" height="48"/>
     <div><strong>VDS Shorts Factory</strong><span>{doctor?.app_version?tr("Версия {0}",[doctor.app_version]):'…'}</span></div>
    </div>
    <dl className="about-facts">
     <div><dt>{tr("Автор")}</dt><dd>Uladzislau Dudarau</dd></div>
     <div><dt>{tr("Лицензия")}</dt><dd>MIT</dd></div>
     {doctor?.system&&<div><dt>{tr("Система")}</dt><dd>{doctor.system}</dd></div>}
    </dl>
    <ul className="about-links">
     {links.map(([href,label])=><li key={href}><a href={href} target="_blank" rel="noopener noreferrer">{label}<ArrowUpRight size={14} aria-hidden="true"/></a></li>)}
    </ul>
    <LegalLinks/>
    <p className="about-copy">© 2026 Uladzislau Dudarau</p>
   </div>
  </div>
  <div className="settings-row">
   <div><h2>{tr("Новости от автора")}</h2><p>{tr("При открытии и каждые 10 минут приложение проверяет новости на GitHub. GitHub видит IP-адрес и название приложения. Проекты, ключи и отметки о прочтении не передаются.")}</p></div>
   <div className="panel settings-form"><label className="toggle-row"><div><span>{tr("Сообщать о новых функциях")}</span></div><input type="checkbox" role="switch" checked={news} onChange={e=>onNews(e.target.checked)}/></label></div>
  </div>
  <div className="settings-row">
   <div><h2>{tr("Диагностика")}</h2><p>{tr("Один процесс Whisper, один облачный анализ и один FFmpeg одновременно. Число ограничено для памяти и температуры.")}</p><p>{tr("Реальный Gemini без подключённого ключа не проверен.")}</p></div>
   <div className="panel settings-form">
    {rows.length?rows.map(([k,v])=><div className="diagnostic-row" key={k}><span>{k}</span><code>{String(v)}</code></div>):<p>{tr("Диагностика недоступна")}</p>}
    <h3>{tr("Границы автоматизации")}</h3>
    {doctor?.limits?.map((l,i)=><p className="muted" key={i}>{l}</p>)}
   </div>
  </div>
 </>;
}
