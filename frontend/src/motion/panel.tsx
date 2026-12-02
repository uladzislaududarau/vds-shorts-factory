// «Motion 3D» category of the montage subtitles: style cards animated live on the project's own words,
// motion/depth/font/colour/position controls, sound effects and a reset to the defaults.
import React,{useEffect,useMemo,useRef,useState} from 'react';
import {Select} from '../components/ui/select';
import {Check,Play,RotateCcw,Sparkles,Volume2} from 'lucide-react';
import {tr} from '../i18n';
import {Button} from '../components/ui/button';
import {MotionEngine} from './engine';
import {FONT_LABELS,type FontId} from './fonts';
import {BOLD_ORDER,MINIMAL_ORDER} from './styles';
import {DEFAULT_MOTION,type MotionSettings,type SfxKind,type Spec,type StyleId} from './types';
import type {Word} from './analysis';

export const STYLE_INFO=():Record<'smart'|StyleId,{label:string;hint:string}>=>({
 smart:{label:'Smart Cinematic',hint:tr("Сам сочетает стили по смыслу и ритму речи: спокойная строка и редкие мощные акценты")},
 rise:{label:'Rise',hint:tr("Слова выезжают из-под невидимой линии и уходят вверх, как в титрах Apple")},
 cascade:{label:'Cascade',hint:tr("Фраза влетает ускоряющейся волной, произносимое слово загорается")},
 focus:{label:'Focus Pull',hint:tr("Настоящая глубина резкости: фраза выходит из расфокуса, как в кино")},
 marker:{label:'Marker',hint:tr("Плашка-маркер перетекает со слова на слово вместе с голосом")},
 flap:{label:'Split-Flap',hint:tr("Буквы перелистываются, как на табло аэропорта, с тихим щелчком")},
 decode:{label:'Decode',hint:tr("Буквы перебирают символы и по очереди защёлкиваются в слово")},
 monumental:{label:'Monumental 3D',hint:tr("Массивные объёмные буквы встают из глубины, камера медленно облетает")},
 chrome:{label:'Liquid Chrome',hint:tr("Жидкий металл с отражениями студии и мягкой деформацией")},
 brutal:{label:'Brutal Kinetic',hint:tr("Гигантские слова на всю ширину, вертикали и диагонали, жёсткие срезы")},
 tunnel:{label:'Text Tunnel',hint:tr("Полёт сквозь кольца из ваших слов, фраза прилетает из глубины")},
 shatter:{label:'Shatter Impact',hint:tr("Буквы собираются из осколков и разлетаются на куски")},
 editorial:{label:'Luxury Editorial',hint:tr("Курсив с антиквой и разрядка, золото, проявление из-под маски")},
 inflate:{label:'Inflate Motion',hint:tr("Надутые глянцевые буквы на пружинах, сжатие и растяжение")},
 velocity:{label:'Velocity',hint:tr("Пролёты с инерцией, настоящее размытие движения и штрихи скорости")},
 stack:{label:'Infinite Stack',hint:tr("Слова повторяются слоями в глубину, параллакс камеры")},
 holo:{label:'Holographic',hint:tr("Стеклянные буквы с переливом, неоновые грани и сбой проекции")},
});
const SFX_LABEL:Record<SfxKind,string>={whoosh:'Whoosh',bass:'Bass Impact',slam:'Slam',pop:'Pop',glitch:'Glitch',swish:'Swish',shatter:'Shatter',riser:'Riser',tick:'Tick'};

/* ------------------------------------------------------------ live cards */

type Card={spec:Spec;key:string;visible:boolean;phase:number;loop:number;ready:boolean};
/** One WebGL context draws every card (browsers allow only a few contexts); each card is a 2D canvas. */
class CardPool{
 engine:MotionEngine|null=null;cards=new Map<HTMLCanvasElement,Card>();raf=0;last=0;
 private ensure(){
  if(!this.engine){this.engine=new MotionEngine('preview');this.engine.setSize(270,480)}
  if(!this.raf)this.raf=requestAnimationFrame(this.tick);
 }
 set(canvas:HTMLCanvasElement,spec:Spec,loop:number){
  this.ensure();
  const key=JSON.stringify(spec);
  const prev=this.cards.get(canvas);
  if(prev&&prev.key===key)return;
  const card:Card={spec,key,visible:prev?.visible??true,phase:prev?.phase??Math.random()*loop,loop,ready:false};
  this.cards.set(canvas,card);
  this.engine!.setSpec(spec,key).then(()=>{card.ready=true}).catch(()=>{});
 }
 visible(canvas:HTMLCanvasElement,v:boolean){const c=this.cards.get(canvas);if(c)c.visible=v}
 remove(canvas:HTMLCanvasElement){
  this.cards.delete(canvas);
  if(!this.cards.size){cancelAnimationFrame(this.raf);this.raf=0;this.engine?.dispose();this.engine=null}
 }
 tick=(now:number)=>{
  this.raf=requestAnimationFrame(this.tick);
  if(now-this.last<45)return; // ~22 fps is plenty for thumbnails
  this.last=now;
  const e=this.engine;if(!e)return;
  for(const [canvas,c] of this.cards){
   if(!c.visible||!c.ready)continue;
   // A card whose timeline was evicted is prepared again instead of staying blank.
   if(!e.use(c.key)){c.ready=false;e.setSpec(c.spec,c.key).then(()=>{c.ready=true}).catch(()=>{});continue}
   // Reduced motion: a still frame with the whole phrase on screen instead of a loop.
   const t=REDUCED()?c.spec.words[c.spec.words.length-1].end:((now/1000+c.phase)%c.loop);
   e.render(t,{samples:1});
   const g=canvas.getContext('2d');if(!g)continue;
   // Crop the middle of the 9:16 frame: the words, not the empty sky.
   const src=e.canvas,sw=src.width,sh=src.height,ch=sw*canvas.height/canvas.width;
   g.clearRect(0,0,canvas.width,canvas.height);
   g.drawImage(src,0,(sh-ch)/2,sw,ch,0,0,canvas.width,canvas.height);
  }
 };
}
const REDUCED=()=>typeof matchMedia!=='undefined'&&matchMedia('(prefers-reduced-motion: reduce)').matches;
const pool=new CardPool();

function cardWords(words:Word[],style:'smart'|StyleId):{words:Word[];loop:number}{
 // The project's own first phrases, re-timed to a short loop; no stock demo sentences.
 const count=style==='smart'?6:3;
 const picked=words.slice(0,count);
 const source=picked.length?picked.map(w=>w.word):[STYLE_INFO()[style].label.split(' ')[0]];
 let t=.12;
 const out=source.map(word=>{const start=t;t+=Math.min(.42,.16+[...word].length*.035);return {word,start:+start.toFixed(3),end:+(t-.03).toFixed(3),clip:0}});
 return {words:out,loop:Math.max(1.9,t+.95)};
}

function StyleCard({id,chosen,settings,words,backdrop,onPick}:{id:'smart'|StyleId;chosen:boolean;settings:MotionSettings;words:Word[];backdrop?:string|null;onPick:()=>void}){
 const canvas=useRef<HTMLCanvasElement>(null);
 const info=STYLE_INFO()[id];
 const sample=useMemo(()=>cardWords(words,id),[words.map(w=>w.word).join(' '),id]);
 const spec=useMemo<Spec>(()=>({width:1080,height:1920,fps:30,duration:sample.loop,format:'9:16',faces:[],words:sample.words,
  motion:{...settings,style:id,position:'center',size_scale:1,vertical_offset:0,avoid_faces:false,safe_zones:false,motion_blur:false,sfx:{...settings.sfx,enabled:false}}}),[sample,settings,id]);
 useEffect(()=>{const el=canvas.current;if(!el)return;
  const io=new IntersectionObserver(([e])=>pool.visible(el,e.isIntersecting));io.observe(el);
  return()=>{io.disconnect();pool.remove(el)}},[]);
 useEffect(()=>{if(canvas.current)pool.set(canvas.current,spec,sample.loop)},[spec]);
 return <button type="button" className={'motion-card'+(chosen?' chosen':'')+(id==='smart'?' smart':'')} onClick={onPick} aria-pressed={chosen} title={info.hint}>
  <span className="motion-card-stage" style={backdrop?{backgroundImage:`url(${backdrop})`}:undefined}><canvas ref={canvas} width={id==='smart'?300:240} height={id==='smart'?220:240}/></span>
  <strong>{id==='smart'&&<Sparkles size={12}/>}{info.label}</strong>
  <small>{info.hint}</small>
  {chosen&&<Check size={14} className="motion-card-check"/>}
 </button>;
}

/* ------------------------------------------------------------ panel */

let sfxContext:AudioContext|null=null;
async function playSfx(kind:SfxKind,volume:number){
 const C=window.AudioContext||(window as any).webkitAudioContext;
 sfxContext=sfxContext||new C();
 const data=await fetch(`/api/motion/sfx/${kind}.wav`).then(r=>r.arrayBuffer());
 const buffer=await sfxContext.decodeAudioData(data);
 const src=sfxContext.createBufferSource(),gain=sfxContext.createGain();
 gain.gain.value=Math.max(.05,volume);src.buffer=buffer;src.connect(gain);gain.connect(sfxContext.destination);src.start();
}

export function MotionPanel({value,onChange,words,backdrop}:{value:MotionSettings;onChange:(v:MotionSettings)=>void;words:Word[];backdrop?:string|null}){
 const m={...DEFAULT_MOTION,...value,sfx:{...DEFAULT_MOTION.sfx,...(value?.sfx||{})}};
 const set=(patch:Partial<MotionSettings>)=>onChange({...m,...patch});
 const setSfx=(patch:Partial<MotionSettings['sfx']>)=>onChange({...m,sfx:{...m.sfx,...patch}});
 const [webgl]=useState(()=>{try{return !!document.createElement('canvas').getContext('webgl2')}catch{return false}});
 const changed=JSON.stringify(m)!==JSON.stringify(DEFAULT_MOTION);
 if(!webgl)return <div className="notice-box">{tr("Motion 3D требует WebGL 2, а он отключён в этом окне. Обновите систему или включите аппаратное ускорение.")}</div>;
 const shift=Math.round(m.vertical_offset*100);
 return <div className="motion-panel">
  <label className="range-label"><span>{tr("Размер")}</span><input type="range" min={50} max={150} step={5} value={Math.round(m.size_scale*100)} aria-valuetext={Math.round(m.size_scale*100)+'%'} onChange={e=>set({size_scale:+e.target.value/100})}/><span className="mini-value" aria-hidden="true">{Math.round(m.size_scale*100)}%</span></label>
  <label className="range-label"><span>{tr("Сдвиг по вертикали")}</span><input type="range" min={-40} max={40} value={shift} aria-valuetext={(shift<0?tr("Выше")+' ':shift>0?tr("Ниже")+' ':'')+Math.abs(shift)+'%'} onChange={e=>set({vertical_offset:+e.target.value/100})}/><span className="mini-value" aria-hidden="true">{shift>0?'+':''}{shift}%</span></label>
  <div className="motion-grid">
   <StyleCard id="smart" chosen={m.style==='smart'} settings={m} words={words} backdrop={backdrop} onPick={()=>set({style:'smart'})}/>
  </div>
  <h3 className="motion-group">{tr("Тонкие")}<small>{tr("Один точный приём, легко читать")}</small></h3>
  <div className="motion-grid">
   {MINIMAL_ORDER.map(id=><StyleCard key={id} id={id} chosen={m.style===id} settings={m} words={words} backdrop={backdrop} onPick={()=>set({style:id})}/>)}
  </div>
  <h3 className="motion-group">{tr("Мощные 3D")}<small>{tr("Объём, свет и физика для акцентов")}</small></h3>
  <div className="motion-grid">
   {BOLD_ORDER.map(id=><StyleCard key={id} id={id} chosen={m.style===id} settings={m} words={words} backdrop={backdrop} onPick={()=>set({style:id})}/>)}
  </div>

  <h3 className="montage-subhead">{tr("Движение и объём")}</h3>
  <label className="range-label">{tr("Интенсивность")}<input type="range" min={0} max={1} step={.05} value={m.intensity} onChange={e=>set({intensity:+e.target.value})}/><span className="mini-value">{m.intensity<.34?tr("спокойно"):m.intensity>.72?tr("мощно"):tr("уверенно")}</span></label>
  <label className="range-label">{tr("Глубина 3D")}<input type="range" min={0} max={1} step={.05} value={m.depth} onChange={e=>set({depth:+e.target.value})}/><span className="mini-value">{Math.round(m.depth*100)}%</span></label>

  <div className="form-grid">
   <label className="field"><span>{tr("Шрифт")}</span><Select value={m.font} onChange={e=>set({font:e.target.value as MotionSettings['font']})}>
    <option value="auto">{tr("Шрифт стиля")}</option>{(Object.keys(FONT_LABELS) as FontId[]).map(f=><option key={f} value={f}>{FONT_LABELS[f]}</option>)}</Select></label>
   <label className="field"><span>{tr("Положение")}</span><Select value={m.position} onChange={e=>set({position:e.target.value as MotionSettings['position']})}>
    <option value="auto">{tr("Авто — по композиции и лицам")}</option><option value="top">{tr("Вверху")}</option><option value="center">{tr("По центру")}</option><option value="bottom">{tr("Внизу")}</option></Select></label>
  </div>
  <div className="motion-colors">
   <ColorPick label={tr("Цвет текста")} value={m.color} onChange={v=>set({color:v})}/>
   <ColorPick label={tr("Цвет акцента")} value={m.accent} onChange={v=>set({accent:v})}/>
  </div>
  <Toggle label={tr("Безопасные зоны Shorts, Reels и TikTok")} description={tr("Текст не заходит под кнопки справа, подпись снизу и строку сверху.")} checked={m.safe_zones} onChange={v=>set({safe_zones:v})}/>
  <Toggle label={tr("Не закрывать лица")} description={tr("Лица в кадре находятся на этом компьютере, и текст уходит выше или ниже.")} checked={m.avoid_faces} onChange={v=>set({avoid_faces:v})}/>
  <Toggle label={tr("Размытие движения")} description={tr("Настоящий motion blur из промежуточных кадров. Экспорт идёт чуть дольше.")} checked={m.motion_blur} onChange={v=>set({motion_blur:v})}/>

  <h3 className="montage-subhead">{tr("Звуковые эффекты")}</h3>
  <Toggle label={tr("Звуки к анимации")} description={tr("Синтезированы на этом компьютере. Под речью автоматически тише на 6 дБ.")} checked={m.sfx.enabled} onChange={v=>setSfx({enabled:v})}/>
  {m.sfx.enabled&&<>
   <label className="range-label"><Volume2 size={14}/>{tr("Громкость")}<input type="range" min={0} max={1} step={.05} value={m.sfx.volume} onChange={e=>setSfx({volume:+e.target.value})}/><span className="mini-value">{Math.round(m.sfx.volume*100)}%</span></label>
   <Toggle label={tr("Только на акцентах")} checked={m.sfx.accents_only} onChange={v=>setSfx({accents_only:v})}/>
   <div className="motion-sfx">{(Object.keys(SFX_LABEL) as SfxKind[]).map(k=><button key={k} type="button" onClick={()=>playSfx(k,m.sfx.volume).catch(()=>{})}><Play size={10}/>{SFX_LABEL[k]}</button>)}</div>
  </>}
  <div className="motion-reset"><Button size="sm" variant="ghost" disabled={!changed} onClick={()=>onChange({...DEFAULT_MOTION,sfx:{...DEFAULT_MOTION.sfx}})}><RotateCcw size={14}/>{tr("Сбросить настройки Motion 3D")}</Button></div>
 </div>;
}

function ColorPick({label,value,onChange}:{label:string;value:string|null;onChange:(v:string|null)=>void}){
 return <div className="motion-color"><span>{label}</span><div>
  <input type="color" aria-label={label} value={value||'#ffffff'} onChange={e=>onChange(e.target.value.toUpperCase())}/>
  <button type="button" className={value?'':'chosen'} onClick={()=>onChange(null)}>{tr("Цвета стиля")}</button>
 </div></div>;
}
function Toggle({label,checked,onChange,description}:{label:string;checked:boolean;onChange:(v:boolean)=>void;description?:string}){
 return <label className="toggle-row"><span>{label}{description&&<small className="muted">{description}</small>}</span><input type="checkbox" checked={checked} onChange={e=>onChange(e.target.checked)}/></label>;
}
