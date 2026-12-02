// From words to beats: grouping, accents, style choice (Smart Cinematic), timing, layout and sound effects.
// A pure function of the spec: the preview and the export build the identical timeline.
import {analyse,groupWords,hash,isQuestionPhrase,type Analysed,type Mood} from './analysis';
import {facesDuring,layoutBeat} from './layout';
import {STYLES,resolveStyle} from './styles';
import type {Beat,SfxEvent,SfxKind,Spec,StyleId,Timeline,Zone} from './types';

const SFX_GAIN:Record<SfxKind,number>={whoosh:.5,bass:.85,slam:.7,pop:.42,glitch:.38,swish:.4,shatter:.62,riser:.45,tick:.3};
const RAIL_RULES={maxWords:4,maxChars:24,maxSeconds:2.8,gap:.45};

function embedStyle(mood:Mood|null,ws:Analysed[],seed:number,last:StyleId|null):StyleId{
 const pick=(options:StyleId[])=>{const list=options.filter(s=>s!==last);return list[Math.floor(hash(seed,'embed')*list.length)]||options[0]};
 if(isQuestionPhrase(ws))return pick(['tunnel','holo']);
 switch(mood){
  case 'impact':return pick(['shatter','brutal']);
  case 'money':return pick(['chrome','monumental','flap']);
  case 'positive':return pick(['inflate','chrome']);
  case 'tech':return pick(['holo','tunnel','decode']);
  case 'list':return pick(['stack','brutal']);
 }
 if(ws.some(w=>w.number))return pick(['flap','monumental','shatter']);
 if(ws.some(w=>/!/.test(w.word)))return pick(['brutal','shatter']);
 return pick(['brutal','monumental','stack','velocity']);
}

export function buildTimeline(spec:Spec):Timeline{
 const s=spec.motion;const W=spec.width,H=spec.height;
 const words=analyse(spec.words.filter(w=>w.word.trim()&&w.end>w.start).map(w=>({...w,word:w.word.trim()})));
 const smart=s.style==='smart';
 const rules=smart?RAIL_RULES:STYLES[s.style as StyleId].group;
 const groups=groupWords(words,rules);
 const beats:Beat[]=[];
 let lastEmbed=-99,lastEmbedStyle:StyleId|null=null,railStyle:StyleId='rise',dir=1,sentence=0;
 groups.forEach((g,i)=>{
  const seed=hash(g[0].start.toFixed(3),g.map(w=>w.clean).join(' '));
  const peak=g.reduce((b,w,k)=>w.score>g[b].score?k:b,0);
  const accent=g[peak].score>=(g.length<=2?.42:.36)?peak:-1;
  const prev=groups[i-1];
  const pauseBefore=prev?g[0].start-prev[prev.length-1].end:9;
  const newSentence=!prev||prev[prev.length-1].sentenceEnd||(prev[0].clip??-1)!==(g[0].clip??-1)||pauseBefore>.9;
  if(newSentence&&i>0){sentence++;dir=hash(seed,'dir')>.5?1:-1}
  const mood=accent>=0&&g[accent].mood?g[accent].mood:(g.find(w=>w.mood)?.mood??null);
  let style:StyleId,role:'rail'|'embed'='embed';
  if(!smart)style=s.style as StyleId;
  else{
   const chars=g.reduce((n,w)=>n+[...w.clean].length,0),span=Math.max(.3,g[g.length-1].end-g[0].start);
   const rate=chars/span;
   const peakScore=accent>=0?g[accent].score:0;
   const strong=peakScore>=.78||(peakScore>=.5&&pauseBefore>=.8&&g.length<=3)||g.some(w=>/!/.test(w.word)&&w.score>.5);
   const prevEmbed=beats.length&&beats[beats.length-1].role==='embed';
   if(strong&&g[0].start-lastEmbed>=3.2&&!prevEmbed){
    style=embedStyle(mood,g,seed,lastEmbedStyle);lastEmbed=g[0].start;lastEmbedStyle=style;
   }else{
    // The rail is quiet and keeps one look per sentence: fast talk gets the Marker (easy to follow),
    // slow considered speech a Focus pull, a sentence after a real pause cascades in, the rest Rises.
    if(newSentence)railStyle=rate>17?'marker':rate<8.5&&g.length>=3?'focus':pauseBefore>1.2&&g.length>=3?'cascade':'rise';
    style=railStyle;role='rail';
   }
  }
  const def=resolveStyle(style,s,role);
  const forced:Record<string,Zone>={top:'upper',center:'center',bottom:'lower'};
  const zones:Zone[]=s.position!=='auto'?[forced[s.position]]:role==='rail'?['lower','upper','center']:def.layout.zones;
  const tm=def.timing;
  const start=g[0].start-tm.lead;
  const last=g[g.length-1];
  const next=groups[i+1];
  const nextIn=next?next[0].start-STYLES[smart?'monumental':(s.style as StyleId)].timing.lead:spec.duration;
  // Hold after the last word, but hand over to the next beat on time (the exit overlaps its entry slightly).
  let exitAt=Math.min(last.end+tm.hold,nextIn+.04);
  if(next&&next[0].start-last.end<.25)exitAt=Math.min(exitAt,next[0].start-.02);
  exitAt=Math.max(exitAt,last.end-.05,start+.45);
  exitAt=Math.min(exitAt,Math.max(start+.2,spec.duration-tm.outDur*.6));
  // Two phrases never share the screen for long: the exit is compressed to finish as the next phrase lands.
  const nextLand=next?next[0].start-STYLES[smart?'monumental':(s.style as StyleId)].timing.lead*.6+.1:Infinity;
  const out=Math.min(spec.duration,exitAt+tm.outDur,Math.max(exitAt+.12,nextLand));
  const faces=s.avoid_faces?facesDuring(spec.faces,start,out,W,H):[];
  const variant=Math.floor(hash(seed,'variant')*3);
  const layout=layoutBeat(g,accent,def,{W,H,format:spec.format,safe:s.safe_zones,zones,faces,variant,
   sizeScale:s.size_scale??1,verticalOffset:s.vertical_offset??0,rotate:style==='brutal'&&role==='embed'||(!smart&&style==='brutal')});
  beats.push({id:`b${i}-${Math.round(g[0].start*1000)}`,index:i,style,role,in:start,out,exitAt,outDur:Math.max(.12,out-exitAt),words:g,accent,layout,seed,mood,variant,dir:sentence%2?-dir:dir});
 });
 return {beats,sfx:sfxEvents(beats,words,s),width:W,height:H,duration:spec.duration,fps:spec.fps};
}

/** Word timing helpers shared by every style. */
export const wordIn=(beat:Beat,k:number)=>Math.max(beat.in,beat.words[k].start-STYLES[beat.style].timing.lead*.6);

function sfxEvents(beats:Beat[],words:Analysed[],s:Spec['motion']):SfxEvent[]{
 if(!s.sfx.enabled||s.sfx.volume<=0)return [];
 const raw:{kind:SfxKind;t:number;weight:number;accent:boolean}[]=[];
 beats.forEach((b,bi)=>{
  const def=STYLES[b.style];const land=def.timing.land;const rail=b.role==='rail';
  const first=wordIn(b,0)+land;
  if(def.sfx.enter&&!rail)raw.push({kind:def.sfx.enter,t:first,weight:1,accent:false});
  if(rail&&b.style==='velocity'&&def.sfx.enter&&bi%2===0)raw.push({kind:'swish',t:first,weight:.6,accent:false});
  if(def.sfx.word&&!rail)b.words.forEach((w,k)=>{if(k!==b.accent)raw.push({kind:def.sfx.word!,t:wordIn(b,k)+land,weight:.75,accent:false})});
  if(b.accent>=0&&def.sfx.accent){
   const t=wordIn(b,b.accent)+land;
   if(def.sfx.accent==='riser'){if(t-1.6>(beats[bi-1]?.out??0)-.2)raw.push({kind:'riser',t,weight:.9,accent:true})}
   else raw.push({kind:def.sfx.accent,t,weight:rail?.55:1,accent:true});
  }
  if(def.sfx.exit&&!rail)raw.push({kind:def.sfx.exit,t:b.exitAt+.04,weight:.9,accent:false});
 });
 // Effects never pile up: one per 0.16 s, the stronger one wins; accents-only mode keeps the hits.
 raw.sort((a,b)=>a.t-b.t||b.weight-a.weight);
 const kept:typeof raw=[];
 for(const e of raw){
  if(s.sfx.accents_only&&!e.accent)continue;
  const prev=kept[kept.length-1];
  if(prev&&e.t-prev.t<.16){if(e.weight>prev.weight)kept[kept.length-1]=e;continue}
  kept.push(e);
 }
 // Under speech an effect is pulled down 6 dB so it never masks the words.
 const speaking=(t:number)=>words.some(w=>w.start<t+.25&&w.end>t-.05);
 return kept.map(e=>({kind:e.kind,t:+Math.max(0,e.t).toFixed(3),gain:+Math.min(1,SFX_GAIN[e.kind]*e.weight*s.sfx.volume*(speaking(e.t)?.5:1)).toFixed(3)}));
}
