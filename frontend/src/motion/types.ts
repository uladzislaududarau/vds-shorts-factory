import type {Face,FontId} from './fonts';
import type {Analysed,Mood,Word} from './analysis';
import type {VideoAspect} from '../video-formats';

export const ENGINE='motion-2';
export type StyleId='rise'|'cascade'|'focus'|'marker'|'flap'|'decode'|'monumental'|'chrome'|'brutal'|'tunnel'|'shatter'|'editorial'|'inflate'|'velocity'|'stack'|'holo';
export type SfxKind='whoosh'|'bass'|'slam'|'pop'|'glitch'|'swish'|'shatter'|'riser'|'tick';
export type MotionSettings={style:'smart'|StyleId;intensity:number;depth:number;font:'auto'|FontId;color:string|null;accent:string|null;
 position:'auto'|'top'|'center'|'bottom';size_scale:number;vertical_offset:number;safe_zones:boolean;avoid_faces:boolean;motion_blur:boolean;sfx:{enabled:boolean;volume:number;accents_only:boolean}};
export const DEFAULT_MOTION:MotionSettings={style:'smart',intensity:.7,depth:.6,font:'auto',color:null,accent:null,position:'auto',size_scale:1,vertical_offset:0,safe_zones:true,avoid_faces:true,motion_blur:true,sfx:{enabled:true,volume:.7,accents_only:false}};
export type FaceBox=[number,number,number,number];
export type FaceSample={t:number;faces:FaceBox[]};
/** What the engine draws: the same object comes from the server for export and from the editor for preview. */
export type Spec={width:number;height:number;fps:number;duration:number;format:VideoAspect;motion:MotionSettings;words:Word[];faces:FaceSample[]};
export type SfxEvent={kind:SfxKind;t:number;gain:number};
export type Zone='upper'|'center'|'lower';

export type GlyphPlace={char:string;x:number;y:number;size:number;face:Face;word:number;line:number;i:number;w:number};
export type WordPlace={index:number;text:string;x:number;y:number;width:number;size:number;line:number;face:Face;accent:boolean;glyphs:GlyphPlace[];start:number;end:number;score:number};
export type Layout={words:WordPlace[];box:{x:number;y:number;w:number;h:number};rotation:number;zone:Zone;lines:number;mode:'stack'|'justify'|'vertical'|'diagonal'|'editorial'};
export type Beat={id:string;index:number;style:StyleId;role:'rail'|'embed';in:number;out:number;exitAt:number;outDur:number;words:Analysed[];accent:number;layout:Layout;seed:number;mood:Mood|null;variant:number;dir:number};
export type Timeline={beats:Beat[];sfx:SfxEvent[];width:number;height:number;duration:number;fps:number};
