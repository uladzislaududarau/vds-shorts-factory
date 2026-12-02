// Meaning and rhythm of speech for Motion 3D. Russian first (stems cover its rich morphology),
// English and other Latin-script languages work through the same rules. Everything is deterministic.

export type Word={word:string;start:number;end:number;clip?:number};
export type Mood='plain'|'impact'|'positive'|'tech'|'money'|'question'|'calm'|'fast'|'list';
export type Analysed=Word&{index:number;clean:string;score:number;stop:boolean;mood:Mood|null;number:boolean;pauseAfter:number;sentenceEnd:boolean;comma:boolean};

const STOP=new Set(('и в во не на с со к ко по о об обо от до из у за для а но или либо же ли бы то это как что чтобы так я ты он она оно мы вы они мой моя моё мои твой твоя его её их наш ваш свой этот эта эти тот та те там тут здесь вот ну да нет уже ещё еще просто тоже также если когда где куда при про над под между через без после перед всё-таки ведь лишь даже был была было были быть есть будет который которая которые которых чем него неё них нам вам им мне тебе себя себе ей ему меня тебя нас вас '+
 'the a an to of and or in on at is are was were be been it its this that these those i you he she we they my your his her our their me him us them as for with by from but if then so do does did not no yes just very also than there here what which who whom how when where why will would can could should may might de la le les el los las un une et en del der die das und ein eine il lo gli e o da di ve bir bu').split(' '));
const NEGATION=new Set(['не','ни','нет','never','not','no','nie','nicht','jamais','nunca']);
// Prefix stems: "деньг" matches деньги, деньгами, денег is listed separately.
const MOODS:[Mood,string[]][]=[
 ['impact',['никогд','нельз','стоп','ошибк','ошибоч','опасн','проблем','провал','ужас','шок','взрыв','разруш','убива','конец','запрещ','срочн','внимани','важн','главн','обязательн','категорич','худш','катастроф','never','stop','mistake','danger','fail','worst','warning','important','must','crash','break','boom','dead','kill','destroy']],
 ['positive',['круто','крут','класс','супер','отличн','прекрасн','люблю','любов','счасть','весел','кайф','обожа','радост','восторг','мечт','улыб','ура','вау','лучш','идеальн','побед','amazing','love','great','awesome','happy','fun','best','perfect','dream','win','wow','cool','beautiful']],
 ['tech',['нейросет','ии','ai','технолог','будущ','робот','цифров','данны','алгоритм','код','программ','компьютер','интернет','смартфон','приложени','виртуальн','космос','future','tech','data','robot','digital','code','software','neural','space','quantum','cyber']],
 ['money',['деньг','денег','доход','заработ','рубл','доллар','евро','бизнес','продаж','богат','миллион','миллиард','тысяч','бюджет','инвест','прибыл','цена','стоимост','бесплатн','скидк','money','rich','income','profit','sale','price','free','million','billion','business','cash','invest','dollar']],
 ['list',['во-первых','во-вторых','в-третьих','первое','второе','третье','шаг','пункт','правило','совет','лайфхак','first','second','third','step','rule','tip']],
];
const QUESTION=['почему','зачем','как','что','кто','где','когда','какой','какая','какие','сколько','разве','неужели','why','how','what','who','where','when','which'];
const POWER=['самы','никто','ничего','все','всё','всегд','каждый','только','реальн','абсолютн','полностью','навсегда','впервые','сразу','мгновенн','невероятн','секрет','правд','запомн','смотри','внимательн','топ','огонь','максимум','минимум','only','always','everyone','nobody','nothing','secret','truth','instantly','forever','first','ever','real','totally','absolutely','incredible','insane','crazy'];

export const cleanWord=(w:string)=>w.toLocaleLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu,'');
const hasStem=(w:string,stems:string[])=>stems.some(s=>s.length<=3?w===s:w.startsWith(s));
export const isNumber=(w:string)=>/\d/.test(w)||/^(ноль|один|одна|два|две|три|четыре|пять|шесть|семь|восемь|девять|десять|сто|тысяч|миллион|миллиард|half|zero|one|two|three|four|five|six|seven|eight|nine|ten|hundred|thousand|million|billion)/i.test(cleanWord(w));

/** Score every word for emphasis (0…1+) and tag its mood. Pure function of the words. */
export function analyse(words:Word[]):Analysed[]{
 const per=words.map(w=>Math.max(.04,w.end-w.start)/Math.max(1,[...cleanWord(w.word)].length));
 const sorted=[...per].sort((a,b)=>a-b);const median=sorted[Math.floor(sorted.length/2)]||.07;
 return words.map((w,i)=>{
  const clean=cleanWord(w.word);
  const stop=!clean||STOP.has(clean)||[...clean].length<=1;
  const number=isNumber(w.word);
  const next=words[i+1];const pauseAfter=next?Math.max(0,next.start-w.end):1;
  const sentenceEnd=/[.!?…]["»”)]*$/.test(w.word);const comma=/[,;:—–-]["»”)]*$/.test(w.word);
  let mood:Mood|null=null;
  for(const [m,stems] of MOODS)if(hasStem(clean,stems)){mood=m;break}
  if(number&&!mood)mood='money';
  let score=0;
  if(!stop){
   score+=.12+Math.min(.18,Math.max(0,[...clean].length-4)*.03);
   if(number)score+=.55;
   if(/[%$€₽£¥]/.test(w.word))score+=.25;
   if(mood==='impact'||mood==='money')score+=.42;else if(mood)score+=.3;
   if(hasStem(clean,POWER))score+=.4;
   if(w.word.length>2&&w.word===w.word.toLocaleUpperCase()&&/\p{L}/u.test(w.word))score+=.35;
   if(/!["»”)]*$/.test(w.word))score+=.35;
   if(/\?["»”)]*$/.test(w.word))score+=.15;
   if(i>0&&NEGATION.has(cleanWord(words[i-1].word)))score+=.25;
   score+=Math.min(.3,Math.max(0,per[i]/median-1.15)*.35); // stretched, slowly spoken words carry weight
   if(pauseAfter>.3)score+=.12;
   if(sentenceEnd)score+=.08;
  }
  return {...w,index:i,clean,score,stop,mood,number,pauseAfter,sentenceEnd,comma};
 });
}

export const isQuestionPhrase=(ws:Analysed[])=>ws.some(w=>/\?["»”)]*$/.test(w.word))||(ws.length>0&&QUESTION.includes(ws[0].clean)&&ws.length<=6&&ws[ws.length-1].sentenceEnd&&/\?/.test(ws[ws.length-1].word));

export type GroupRules={maxWords:number;maxChars:number;maxSeconds:number;gap:number};
/** Phrase groups as they appear on screen: broken at pauses, sentence ends, montage cuts and length limits.
 * A preposition or conjunction never hangs at the end of a group (Russian "в", "и", "на" bind forward). */
export function groupWords(words:Analysed[],rules:GroupRules):Analysed[][]{
 const groups:Analysed[][]=[];let cur:Analysed[]=[];
 const chars=(g:Analysed[])=>g.reduce((n,w)=>n+[...w.word].length,0)+Math.max(0,g.length-1);
 const flush=()=>{if(cur.length){groups.push(cur);cur=[]}};
 for(const w of words){
  if(cur.length){
   const last=cur[cur.length-1];
   const gap=w.start-last.end;
   const tooLong=cur.length>=rules.maxWords||chars(cur)+1+[...w.word].length>rules.maxChars||w.end-cur[0].start>rules.maxSeconds;
   if(gap>rules.gap||(w.clip??-1)!==(last.clip??-1)||tooLong||(last.comma&&gap>.12&&cur.length>=2)){
    // Move a dangling function word (and its gap-free run) to the next group.
    const carry:Analysed[]=[];
    while(cur.length>1&&cur[cur.length-1].stop&&!cur[cur.length-1].sentenceEnd&&!cur[cur.length-1].comma&&gap<=rules.gap&&(w.clip??-1)===(cur[cur.length-1].clip??-1))carry.unshift(cur.pop()!);
    flush();cur=carry;
   }
  }
  cur.push(w);
  if(w.sentenceEnd)flush();
 }
 flush();
 // A lone short function word is merged into its neighbour.
 for(let i=0;i<groups.length;i++){
  const g=groups[i];
  if(g.length===1&&g[0].stop&&groups.length>1){
   const next=groups[i+1],prev=groups[i-1];
   if(next&&next[0].start-g[0].end<rules.gap&&(next[0].clip??-1)===(g[0].clip??-1)){next.unshift(g[0]);groups.splice(i,1);i--}
   else if(prev&&g[0].start-prev[prev.length-1].end<rules.gap&&(prev[0].clip??-1)===(g[0].clip??-1)){prev.push(g[0]);groups.splice(i,1);i--}
  }
 }
 return groups;
}

/** Deterministic 0…1 hash (FNV-1a + xorshift), used instead of Math.random everywhere. */
export function hash(...parts:(string|number)[]){
 let h=2166136261;
 for(const p of parts){const s=String(p);for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619)}h^=0x9e37;h=Math.imul(h,16777619)}
 h^=h>>>13;h=Math.imul(h,0x5bd1e995);h^=h>>>15;
 return (h>>>0)/4294967296;
}

/** Russian-aware hyphenation of a word that does not fit: a break after a vowel, never leaving a single
 * letter or splitting before ь/ъ/й. Latin words split by the same vowel rule. Returns the best split near the middle. */
export function hyphenate(word:string):[string,string]|null{
 const chars=[...word];if(chars.length<6)return null;
 const vowel=/[аеёиоуыэюяaeiouyäöüéèàâêîôûáíóú]/i;
 const best:{i:number;d:number}[]=[];
 for(let i=2;i<=chars.length-3;i++){
  const prev=chars[i-1],next=chars[i];
  if(/[ьъй]/i.test(next))continue;
  const leftHasVowel=chars.slice(0,i).some(c=>vowel.test(c)),rightHasVowel=chars.slice(i).some(c=>vowel.test(c));
  if(!leftHasVowel||!rightHasVowel)continue;
  const good=vowel.test(prev)&&!vowel.test(next)?(vowel.test(chars[i+1]||'')?0:.5):vowel.test(prev)?0:(!vowel.test(prev)&&!vowel.test(next)?.3:2);
  best.push({i,d:Math.abs(i-chars.length/2)+good*2});
 }
 if(!best.length)return null;
 best.sort((a,b)=>a.d-b.d);
 const i=best[0].i;
 return [chars.slice(0,i).join('')+'-',chars.slice(i).join('')];
}
