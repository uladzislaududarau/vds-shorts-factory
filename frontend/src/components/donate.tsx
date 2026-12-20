import {tr,useLang} from '../i18n';
import React,{useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {ArrowLeft,Check,Copy,Star,X,Zap} from 'lucide-react';
import qrcode from 'qrcode-generator';
import {Button} from './ui/button';
import {TELEGRAM_STARS_URL} from '../donation-links';
import {SupportDialog} from './support';

// The author's wallets. QR codes are generated from these addresses on this computer — nothing is loaded from the internet.
// Checksums of all addresses verified (bech32 / EIP-55 / base58check / 32-byte ed25519) on 21.11.2026.
const BTC='bc1q8vn6mv7vk2lnlfa3my896cynksxkpl6jnzzezg';
const EVM='0x7cDC8cBbD9AFFaB70B54587A4282e17272CE8c62';   // one address for Ethereum and BNB Smart Chain
const SOL='8Vz1gj6cnaSw1eM3SFtfmyx8JfgVbbVU2mbWYUh5BtZJ';
const TRON='TP1dznp6UirK4yeAhpigSV56U3kndS95CN';
const TON='UQCsTCrcfI6CAwkWWHkbZJeOTCpVBZYE6uQpDbYeK4kaFDPH';   // Gram (ex-Toncoin), network TON

export type Network={label:string;address:string};
export type Coin={ticker:string;name:string;networks:Network[]};

export const COINS:Coin[]=[
 {ticker:'BTC',name:'Bitcoin',networks:[{label:'Bitcoin',address:BTC}]},
 {ticker:'ETH',name:'Ethereum',networks:[{label:'Ethereum (ERC-20)',address:EVM}]},
 {ticker:'USDT',name:'Tether',networks:[{label:'Tron (TRC-20)',address:TRON},{label:'Ethereum (ERC-20)',address:EVM},{label:'BSC (BEP-20)',address:EVM}]},
 {ticker:'USDC',name:'USD Coin',networks:[{label:'Ethereum (ERC-20)',address:EVM},{label:'BSC (BEP-20)',address:EVM}]},
 {ticker:'BNB',name:'BNB',networks:[{label:'BNB Smart Chain (BEP-20)',address:EVM}]},
 {ticker:'SOL',name:'Solana',networks:[{label:'Solana',address:SOL}]},
 {ticker:'TRX',name:'Tron',networks:[{label:'Tron (TRC-20)',address:TRON}]},
 {ticker:'GRAM',name:'Gram',networks:[{label:'TON',address:TON}]},
];

// Simplified coin marks, drawn inline so the dialog works offline.
const MARKS:Record<string,ReactNode>={
 BTC:<><circle cx="16" cy="16" r="16" fill="#F7931A"/><text x="16" y="22.2" textAnchor="middle" fontSize="18" fontWeight="800" fill="#fff" fontFamily="Inter,Arial,sans-serif" transform="rotate(12 16 16)">₿</text></>,
 ETH:<><circle cx="16" cy="16" r="16" fill="#627EEA"/><path d="M16 5v8.1l6.9 3.1z" fill="#fff" fillOpacity=".6"/><path d="M16 5 9.1 16.2l6.9-3.1z" fill="#fff"/><path d="M16 21.5V27l6.9-9.6z" fill="#fff" fillOpacity=".6"/><path d="M16 27v-5.5l-6.9-4.1z" fill="#fff"/><path d="m16 20.3 6.9-4.1-6.9-3.1z" fill="#fff" fillOpacity=".2"/><path d="m9.1 16.2 6.9 4.1v-7.2z" fill="#fff" fillOpacity=".6"/></>,
 USDT:<><circle cx="16" cy="16" r="16" fill="#26A17B"/><path d="M17.9 17.2v0c-.1 0-.7.1-1.9.1-1 0-1.7 0-1.9-.1-3.7-.2-6.4-.8-6.4-1.6s2.7-1.4 6.4-1.6v2.5c.2 0 .9.1 1.9.1 1.2 0 1.8-.1 1.9-.1v-2.5c3.7.2 6.4.8 6.4 1.6s-2.7 1.4-6.4 1.6m0-3.4v-2.3h5.2V8H8.9v3.5h5.2v2.3c-4.2.2-7.4 1-7.4 2s3.2 1.8 7.4 2v7.3h3.8v-7.3c4.2-.2 7.4-1 7.4-2s-3.2-1.8-7.4-2" fill="#fff"/></>,
 USDC:<><circle cx="16" cy="16" r="16" fill="#2775CA"/><path d="M12.6 25.2A9.6 9.6 0 0 1 12.6 6.8M19.4 6.8a9.6 9.6 0 0 1 0 18.4" stroke="#fff" strokeWidth="1.8" fill="none" strokeLinecap="round"/><text x="16" y="21.2" textAnchor="middle" fontSize="14.5" fontWeight="800" fill="#fff" fontFamily="Inter,Arial,sans-serif">$</text></>,
 BNB:<><circle cx="16" cy="16" r="16" fill="#F3BA2F"/><path d="M12.1 14.1 16 10.2l3.9 3.9 2.3-2.3L16 5.6l-6.2 6.2zM5.6 16l2.3-2.3 2.3 2.3-2.3 2.3zm6.5 1.9L16 21.8l3.9-3.9 2.3 2.3L16 26.4l-6.2-6.2zm9.7-1.9 2.3-2.3 2.3 2.3-2.3 2.3zM18.4 16 16 13.6 14.2 15.4l-.2.2-.4.4L16 18.4z" fill="#fff"/></>,
 SOL:<><circle cx="16" cy="16" r="16" fill="#111"/><defs><linearGradient id="sol-g" x1="8" y1="24" x2="24" y2="8" gradientUnits="userSpaceOnUse"><stop stopColor="#9945FF"/><stop offset="1" stopColor="#14F195"/></linearGradient></defs><path d="M10.4 20.4a.6.6 0 0 1 .4-.2h13.4c.3 0 .4.3.2.5l-2.8 2.8a.6.6 0 0 1-.4.2H7.8c-.3 0-.4-.3-.2-.5zm0-11.6a.6.6 0 0 1 .4-.2h13.4c.3 0 .4.3.2.5l-2.8 2.8a.6.6 0 0 1-.4.2H7.8c-.3 0-.4-.3-.2-.5zm11.2 5.8a.6.6 0 0 0-.4-.2H7.8c-.3 0-.4.3-.2.5l2.8 2.8c.1.1.3.2.4.2h13.4c.3 0 .4-.3.2-.5z" fill="url(#sol-g)"/></>,
 TRX:<><circle cx="16" cy="16" r="16" fill="#EB0029"/><path d="M21.9 9.6 7.8 7l7.4 18.7 10.3-12.6zm-.3 1.4 2.2 2.1-5.9 1.1zm-5 2.9-6.2-5.2 10.2 1.9zm-.4.9-1 8.4-5.5-13.9zm.9.4 6.5-1.2-7.5 9.1z" fill="#fff"/></>,
 GRAM:<><path d="M8.8 3.7H23.3Q25.2 3.7 26.3 5.4L31.2 12.8Q31.9 14.2 30.9 15.3L17.1 29.2Q16 30.2 14.9 29.2L1.1 15.3Q.1 14.2.8 12.8L5.7 5.4Q6.8 3.7 8.8 3.7Z" fill="#30A1F5"/><path d="M19.8 7.4 21.6 11.3 25.5 13.05 21.6 14.8 19.8 18.7 18 14.8 14.1 13.05 18 11.3Z" fill="#fff" stroke="#fff" strokeWidth=".8" strokeLinejoin="round"/></>
};

function CoinMark({ticker,size=28}:{ticker:string;size?:number}){
 return <svg className="coin-mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">{MARKS[ticker]}</svg>;
}

function QR({text}:{text:string}){
 const {size,path}=useMemo(()=>{
  const qr=qrcode(0,'M');qr.addData(text);qr.make();
  const n=qr.getModuleCount();let d='';
  for(let r=0;r<n;r++)for(let c=0;c<n;c++)if(qr.isDark(r,c))d+=`M${c},${r}h1v1h-1z`;
  return {size:n,path:d};
 },[text]);
 return <svg className="donate-qr" viewBox={`-2 -2 ${size+4} ${size+4}`} shapeRendering="crispEdges" role="img" aria-label={tr("QR-код адреса")}>
  <rect x={-2} y={-2} width={size+4} height={size+4} fill="#fff"/><path d={path} fill="#000"/>
 </svg>;
}

function useModal(onClose:()=>void){
 const ref=useRef<HTMLDialogElement>(null);
 // Focus starts on the content, not on the quiet close button, so no focus ring is drawn around it on open.
 // On close, focus goes back to the button that opened the window.
 useEffect(()=>{const d=ref.current,opener=document.activeElement as HTMLElement|null;d?.showModal();d?.querySelector<HTMLElement>('[data-initial-focus]')?.focus({preventScroll:true});
  return()=>{d?.close();if(opener?.isConnected)opener.focus({preventScroll:true})}},[]);
 // stopPropagation: the coin popup is nested in the donate dialog — Esc or a backdrop click closes only the top one.
 return {ref,onCancel:(e:React.SyntheticEvent)=>{e.preventDefault();e.stopPropagation();onClose()},onClick:(e:React.MouseEvent)=>{e.stopPropagation();if(e.target===ref.current)onClose()}};
}

function CoinView({coin,onBack}:{coin:Coin;onBack:()=>void}){
 const [index,setIndex]=useState(0);
 const [copied,setCopied]=useState(false);
 const network=coin.networks[index];
 const copy=async()=>{try{await navigator.clipboard.writeText(network.address);setCopied(true);setTimeout(()=>setCopied(false),1800)}catch{}};
 return <div className="donate-view coin-view">
  <div className="coin-head">
   <Button size="icon" className="coin-back" aria-label={tr("Назад")} title={tr("Назад")} onClick={onBack}><ArrowLeft size={17}/></Button>
   <CoinMark ticker={coin.ticker} size={40}/>
   <div><h2>{tr("Отправить")} {coin.ticker}</h2><span>{coin.name}</span></div>
  </div>
  {coin.networks.length>1&&<div className="segmented coin-networks" role="tablist" aria-label={tr("Сеть")}>
   {coin.networks.map((n,i)=><button key={n.label} role="tab" aria-selected={i===index} className={i===index?'chosen':''} onClick={()=>{setIndex(i);setCopied(false)}}>{n.label.match(/\(([^)]+)\)/)?.[1]??n.label}</button>)}
  </div>}
  <div className="coin-qr-frame"><QR text={network.address}/></div>
  <div className="coin-address">
   <span>{tr("Адрес ·")} {network.label}</span>
   <code>{network.address}</code>
  </div>
  <Button variant="default" className={'coin-copy'+(copied?' done':'')} onClick={copy}>{copied?<Check size={16}/>:<Copy size={16}/>}{copied?tr("Адрес скопирован"):tr("Скопировать адрес")}</Button>
  <p className="coin-thanks">{tr("Спасибо! Такие переводы превращаются в новые функции следующих версий.")}</p>
  <p className="coin-warning">{tr("Отправляйте")} {coin.ticker} {tr("только через сеть")} <b>{network.label}</b> {tr("— перевод через другую сеть может потеряться.")}</p>
 </div>;
}

// A filled lightning bolt with a lit facet and two sparks: drawn for the lime button, in the button's ink colour.
function BoltIcon(){
 return <svg className="bolt-icon" width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
  <path d="M13.6 2.2 4.6 13.5h5.7l-1 8.3 9.6-12.2h-5.8z" fill="currentColor" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"/>
  <path d="M13.4 4.7 7.5 12.2h3.9z" fill="#fff" fillOpacity=".75"/>
  <path d="M20.4 3.2 21 4.8l1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6z" fill="currentColor"/>
  <path d="M3.6 6.2 4 7.2l1 .4-1 .4-.4 1-.4-1-1-.4 1-.4z" fill="currentColor" fillOpacity=".7"/>
 </svg>;
}

export function DonateButton({onClick}:{onClick:()=>void}){
 return <button type="button" className="donate-button" onClick={onClick} aria-label={tr("Добавить функции")} title={tr("Новые функции появляются на пожертвования")}>
  <i className="donate-flow" aria-hidden="true"/>
  <BoltIcon/><span>{tr("Добавить функции")}</span>
  <svg className="donate-spark" width="31" height="27" viewBox="0 0 31 27" aria-hidden="true">
   <path d="M17 3Q18.5 12.5 28 14Q18.5 15.5 17 25Q15.5 15.5 6 14Q15.5 12.5 17 3Z" fill="#ecffba" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"/>
   <path d="M5 0Q5.5 4.5 10 5Q5.5 5.5 5 10Q4.5 5.5 0 5Q4.5 4.5 5 0Z" fill="var(--lime)"/>
  </svg>
 </button>;
}

const networksOf=(c:Coin)=>c.networks.length>1?c.networks.map(n=>n.label.match(/\(([^)]+)\)/)?.[1]??n.label).join(' · '):c.networks[0].label.replace(/ \(.*\)/,'');

// The fundraising goal. RAISED is what the author has actually received; update it with each release.
const GOAL=10000,PRICE=2500,RAISED=2815;
const money=(n:number,lang:string)=>'$'+new Intl.NumberFormat(lang).format(n).replace(/[\u202F ]/g,'\u00A0');
type Step={title:string;text:string;ready?:string;hot?:boolean};
const plan=():Step[]=>[
 {ready:'2.0.5',title:tr("Бесплатная озвучка вашим голосом"),text:tr("Без подписки, ключей и лимита на число озвучек — прямо на Mac с Apple Silicon.")},
 {hot:true,title:tr("Шортсы прямо из стрима"),text:tr("Вставляете ссылку со стримовых площадок (Twitch, Kick и др.), и программа сама нарезает лучшие моменты прямо во время эфира!")},
 {title:tr("Ваш ролик на другом языке"),text:tr("Переведём субтитры и озвучку на английский, испанский и другие языки.")},
 {title:tr("Кадр следит за тем, кто говорит"),text:tr("В подкастах камера сама переходит к говорящему, а двоих показывает вместе.")},
];

function Goal(){
 const lang=useLang();
 const steps=plan();
 return <>
  <div className="goal">
   <div className="goal-sum"><b>{money(RAISED,lang)}</b><span>{tr("собрано из {0}",[money(GOAL,lang)])}</span></div>
   <div className="goal-track" role="progressbar" aria-label={tr("Сбор на новые функции")} aria-valuemin={0} aria-valuemax={GOAL} aria-valuenow={RAISED}>
    {steps.map((_,i)=><span key={i}><i style={{width:Math.max(0,Math.min(PRICE,RAISED-i*PRICE))/PRICE*100+'%'}}/></span>)}
   </div>
  </div>
  <ol className="plan">
   {steps.map((p,i)=><li key={i} className={p.ready?'done':''}>
    <span className="plan-num" aria-hidden="true">{i+1}</span>
    <div>
     <h3>{p.title}
      {p.hot&&<span className="bolts" role="img" aria-label={tr("Главная функция")}><Zap/><Zap/><Zap/></span>}
      {p.ready&&<span className="plan-state"><Check size={14} strokeWidth={3} aria-hidden="true"/>{tr("Готово уже в версии {0}",[p.ready])}</span>}
     </h3>
     <p>{p.text}</p>
    </div>
   </li>)}
  </ol>
 </>;
}

export function DonateDialog({onClose}:{onClose:()=>void}){
 const lang=useLang();
 const [coin,setCoin]=useState<Coin|null>(null);
 const [idea,setIdea]=useState(false);
 // Esc steps back from a wallet to the list first, then closes.
 const modal=useModal(()=>coin?setCoin(null):onClose());
 // Switching between the list and a wallet replaces the focused element: keep focus inside the window.
 const body=useRef<HTMLDivElement>(null),first=useRef(true);
 useEffect(()=>{if(first.current){first.current=false;return}body.current?.focus({preventScroll:true})},[coin]);
 return <dialog {...modal} className="donate-dialog goal-dialog" aria-label={tr("Поддержать VDS Shorts Factory")}>
  {/* The close button sits outside the window, quiet and grey; Esc and a click on the backdrop also close. */}
  <button type="button" className="donate-dismiss" aria-label={tr("Закрыть")} title={tr("Закрыть")} onClick={onClose}><X size={16} strokeWidth={1.75} aria-hidden="true"/></button>
  <div ref={body} className={'donate-scroll'+(coin?' has-coin':'')} tabIndex={-1} data-initial-focus>
   <div className="story">
    <div className="story-art">
     <img className="art-scene" src="/brand/donate-goal.webp" width="1100" height="440" alt={tr("Длинный стрим превращается в вертикальные ролики")}/>
    </div>
    <h2>{tr("Соберём {0} — добавим 4 крутые AI-функции",[money(GOAL,lang)])}</h2>
    <p className="story-lead">{tr("VDS Shorts Factory бесплатна и работает на вашем компьютере. Без\u00A0регистраций и\u00A0подписок. Всё, что мы делаем на ваши донаты, выходит бесплатно для всех и развивает этот проект.")}</p>
    <Goal/>
   </div>
   <div className="pay">
    {coin?<CoinView coin={coin} onBack={()=>setCoin(null)}/>:<div className="donate-view">
     <div className="pay-head"><h2>{tr("Ваш вклад — это развитие")}</h2><p>{tr("Выберите способ поддержать проект")}</p></div>
     <div className="pay-list">
      {COINS.map((c,i)=><button key={c.ticker} type="button" className="pay-row" style={{'--i':i} as React.CSSProperties} onClick={()=>setCoin(c)}>
       <CoinMark ticker={c.ticker}/><span><b>{c.ticker}</b><small>{networksOf(c)}</small></span>
      </button>)}
      {TELEGRAM_STARS_URL
       ?<a className="pay-row" style={{'--i':COINS.length} as React.CSSProperties} href={TELEGRAM_STARS_URL} target="_blank" rel="noopener noreferrer"><Star className="stars-mark" size={28} fill="currentColor"/><span><b>Telegram</b><small>Stars</small></span></a>
       :<button className="pay-row pending" style={{'--i':COINS.length} as React.CSSProperties} disabled title={tr("Приём Telegram Stars пока не настроен")}><Star className="stars-mark" size={28} fill="currentColor"/><span><b>Telegram</b><small>Stars</small></span><em className="pay-soon" lang="en">Soon</em></button>}
      <button className="pay-row pending" style={{'--i':COINS.length+1} as React.CSSProperties} disabled title="Revolut — Soon">
       <img className="coin-mark revolut-mark" src="/brand/revolut.svg" width="28" height="28" alt=""/>
       <span><b>Revolut</b><small>EUR / USD</small></span><em className="pay-soon" lang="en">Soon</em>
      </button>
     </div>
     <p className="donate-foot">{tr("Переводы идут напрямую автору, без посредников и комиссии приложения.")}</p>
     <button type="button" className="suggest-link" onClick={()=>setIdea(true)}>{tr("Предложить свою функцию")}</button>
    </div>}
   </div>
  </div>
  {/* The same «Suggest an idea» form as in the support menu. */}
  {idea&&<SupportDialog kind="idea" onClose={()=>setIdea(false)}/>}
 </dialog>;
}
