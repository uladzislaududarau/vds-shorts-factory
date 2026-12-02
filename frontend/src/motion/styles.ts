// The ten Motion 3D systems as data: type, palette, geometry, composition, timing and sound.
// Their motion lives in scene.ts; this file is what layout and timeline need to plan a beat.
import type {Face,FontId} from './fonts';
import type {GroupRules} from './analysis';
import type {Layout,MotionSettings,SfxKind,StyleId,Zone} from './types';

export type StyleDef={
 id:StyleId;
 face:Face;accentFace?:Face;smallFace?:Face;
 uppercase:boolean;tracking:number;smallTracking?:number;
 palette:{color:string;accent:string;side:string};
 group:GroupRules;
 layout:{fill:number;maxLines:number;lineHeight:number;accentScale:number;smallScale?:number;zones:Zone[];mode:Layout['mode'];maxSize:number;minSize:number};
 depth:number;bevel:{size:number;thickness:number;segments:number}|null;
 shear?:number;
 /** Depth of field: aperture radius in output pixels (camera jitter across sub-frames). */
 dof?:number;
 minimal?:boolean;
 blur:number;bloom:number;
 sfx:{enter?:SfxKind;accent?:SfxKind;word?:SfxKind;exit?:SfxKind};
 timing:{lead:number;inDur:number;outDur:number;stagger:number;hold:number;land:number};
};

const G=(maxWords:number,maxChars:number,maxSeconds=2.8,gap=.45):GroupRules=>({maxWords,maxChars,maxSeconds,gap});

export const STYLES:Record<StyleId,StyleDef>={
 // ---- Minimal: one precise idea each, readable at caption size.
 rise:{id:'rise',minimal:true,face:{font:'golos',weight:800},uppercase:false,tracking:-.01,
  palette:{color:'#FFFFFF',accent:'#FFD84D',side:'#3A3A3A'},group:G(4,24,2.8),
  layout:{fill:.88,maxLines:2,lineHeight:1.06,accentScale:1.12,zones:['lower','center','upper'],mode:'stack',maxSize:136,minSize:54},
  depth:.08,bevel:{size:.006,thickness:.008,segments:2},blur:.25,bloom:0,
  sfx:{accent:'swish'},timing:{lead:.1,inDur:.62,outDur:.38,stagger:.012,hold:.35,land:.18}},
 cascade:{id:'cascade',minimal:true,face:{font:'manrope',weight:800},uppercase:false,tracking:-.02,
  palette:{color:'#FFFFFF',accent:'#7CF7C8',side:'#2C2C2C'},group:G(5,28,3),
  layout:{fill:.88,maxLines:2,lineHeight:1.04,accentScale:1.1,zones:['lower','center','upper'],mode:'stack',maxSize:112,minSize:50},
  depth:.06,bevel:{size:.005,thickness:.006,segments:1},blur:.35,bloom:0,
  sfx:{enter:'swish'},timing:{lead:.14,inDur:.2,outDur:.36,stagger:.05,hold:.35,land:.12}},
 focus:{id:'focus',minimal:true,face:{font:'unbounded',weight:600},uppercase:true,tracking:.02,dof:150,
  palette:{color:'#F6F2EA',accent:'#FFB86B',side:'#3A2F25'},group:G(4,22,3),
  layout:{fill:.84,maxLines:2,lineHeight:1.1,accentScale:1.12,zones:['center','lower','upper'],mode:'stack',maxSize:120,minSize:50},
  depth:.1,bevel:{size:.006,thickness:.008,segments:2},blur:.2,bloom:0,
  sfx:{enter:'whoosh'},timing:{lead:.22,inDur:.7,outDur:.5,stagger:.03,hold:.4,land:.38}},
 marker:{id:'marker',minimal:true,face:{font:'golos',weight:800},uppercase:true,tracking:0,
  palette:{color:'#FFFFFF',accent:'#C6F24E',side:'#111111'},group:G(4,24,2.8),
  layout:{fill:.88,maxLines:2,lineHeight:1.12,accentScale:1,zones:['lower','center','upper'],mode:'stack',maxSize:112,minSize:50},
  depth:.05,bevel:null,blur:.2,bloom:0,
  sfx:{accent:'pop'},timing:{lead:.08,inDur:.28,outDur:.26,stagger:.02,hold:.3,land:.05}},
 flap:{id:'flap',minimal:true,face:{font:'oswald',weight:700},uppercase:true,tracking:.04,
  palette:{color:'#F4F1EA',accent:'#FFC93C',side:'#141414'},group:G(3,18,2.8),
  layout:{fill:.82,maxLines:2,lineHeight:1.22,accentScale:1,zones:['center','lower','upper'],mode:'stack',maxSize:150,minSize:54},
  depth:.04,bevel:null,blur:.15,bloom:0,
  sfx:{word:'tick',accent:'tick'},timing:{lead:.16,inDur:.4,outDur:.3,stagger:.035,hold:.4,land:.3}},
 decode:{id:'decode',minimal:true,face:{font:'unbounded',weight:600},uppercase:true,tracking:.03,
  palette:{color:'#EAF7F2',accent:'#7CF7FF',side:'#1E2A2A'},group:G(3,20,2.8),
  layout:{fill:.84,maxLines:2,lineHeight:1.12,accentScale:1.12,zones:['center','lower','upper'],mode:'stack',maxSize:124,minSize:50},
  depth:.06,bevel:{size:.004,thickness:.006,segments:1},blur:.1,bloom:.2,
  sfx:{accent:'glitch'},timing:{lead:.14,inDur:.42,outDur:.3,stagger:.028,hold:.4,land:.36}},
 // ---- Bold 3D systems.
 monumental:{id:'monumental',face:{font:'unbounded',weight:900},uppercase:true,tracking:-.01,
  palette:{color:'#F3EEE6',accent:'#FF5A1F',side:'#3B2A1E'},group:G(3,18,2.6),
  layout:{fill:.9,maxLines:3,lineHeight:1.04,accentScale:1.32,zones:['center','lower','upper'],mode:'stack',maxSize:200,minSize:62},
  depth:.42,bevel:{size:.012,thickness:.014,segments:2},blur:.55,bloom:0,
  sfx:{accent:'bass',enter:'whoosh'},timing:{lead:.12,inDur:.62,outDur:.34,stagger:.032,hold:.45,land:.22}},
 chrome:{id:'chrome',face:{font:'montserrat',weight:900},uppercase:true,tracking:-.02,
  palette:{color:'#E9F0F7',accent:'#FFD27A',side:'#E9F0F7'},group:G(3,18,2.6),
  layout:{fill:.86,maxLines:3,lineHeight:1.02,accentScale:1.28,zones:['center','lower','upper'],mode:'stack',maxSize:190,minSize:60},
  depth:.24,bevel:{size:.022,thickness:.024,segments:4},blur:.45,bloom:.18,
  sfx:{enter:'swish',accent:'whoosh'},timing:{lead:.14,inDur:.8,outDur:.36,stagger:.028,hold:.45,land:.3}},
 brutal:{id:'brutal',face:{font:'oswald',weight:700},accentFace:{font:'russo',weight:400},uppercase:true,tracking:0,
  palette:{color:'#FFFFFF',accent:'#E5FF00',side:'#111111'},group:G(4,22,2.4,.4),
  layout:{fill:.94,maxLines:4,lineHeight:.9,accentScale:1,zones:['center','upper','lower'],mode:'justify',maxSize:330,minSize:70},
  depth:.07,bevel:null,blur:.75,bloom:0,
  sfx:{enter:'swish',accent:'slam'},timing:{lead:.08,inDur:.34,outDur:.24,stagger:.03,hold:.3,land:.12}},
 tunnel:{id:'tunnel',face:{font:'unbounded',weight:900},smallFace:{font:'russo',weight:400},uppercase:true,tracking:0,
  palette:{color:'#FFFFFF',accent:'#7CF7FF',side:'#FF4FD8'},group:G(3,16,2.8),
  layout:{fill:.8,maxLines:3,lineHeight:1.04,accentScale:1.3,zones:['center','upper','lower'],mode:'stack',maxSize:170,minSize:58},
  depth:.28,bevel:{size:.01,thickness:.012,segments:2},blur:.8,bloom:.25,
  sfx:{enter:'whoosh',accent:'bass'},timing:{lead:.3,inDur:.7,outDur:.4,stagger:.04,hold:.4,land:.42}},
 shatter:{id:'shatter',face:{font:'russo',weight:400},uppercase:true,tracking:.01,
  palette:{color:'#FFFFFF',accent:'#FF2E4D',side:'#4A0A14'},group:G(3,16,2.4),
  layout:{fill:.88,maxLines:3,lineHeight:1,accentScale:1.4,zones:['center','lower','upper'],mode:'stack',maxSize:210,minSize:64},
  depth:.2,bevel:{size:.008,thickness:.01,segments:1},blur:.6,bloom:.12,
  sfx:{accent:'slam',exit:'shatter'},timing:{lead:.1,inDur:.5,outDur:.55,stagger:.025,hold:.35,land:.3}},
 editorial:{id:'editorial',face:{font:'manrope',weight:300},accentFace:{font:'playfair',weight:400,italic:true},smallFace:{font:'manrope',weight:300},uppercase:false,tracking:0,smallTracking:.16,
  palette:{color:'#F6F1E7',accent:'#D9B26A',side:'#7A5A26'},group:G(5,30,3.2,.5),
  layout:{fill:.82,maxLines:4,lineHeight:1.08,accentScale:1,smallScale:.3,zones:['lower','upper','center'],mode:'editorial',maxSize:220,minSize:60},
  depth:.05,bevel:{size:.004,thickness:.005,segments:1},blur:.25,bloom:0,
  sfx:{accent:'swish'},timing:{lead:.18,inDur:.95,outDur:.5,stagger:.05,hold:.6,land:.5}},
 inflate:{id:'inflate',face:{font:'unbounded',weight:900},uppercase:true,tracking:.02,
  palette:{color:'#FF7AC6',accent:'#FFE14D',side:'#C2187A'},group:G(3,16,2.6),
  layout:{fill:.86,maxLines:3,lineHeight:1.08,accentScale:1.3,zones:['center','lower','upper'],mode:'stack',maxSize:190,minSize:62},
  depth:.2,bevel:{size:.032,thickness:.075,segments:6},blur:.3,bloom:0,
  sfx:{word:'pop',accent:'pop'},timing:{lead:.08,inDur:.7,outDur:.3,stagger:.045,hold:.4,land:.12}},
 velocity:{id:'velocity',face:{font:'oswald',weight:700},uppercase:true,tracking:.01,shear:.2,
  palette:{color:'#FFFFFF',accent:'#FF3B30',side:'#151515'},group:G(3,20,2.4,.4),
  layout:{fill:.9,maxLines:3,lineHeight:.95,accentScale:1.3,zones:['center','lower','upper'],mode:'stack',maxSize:240,minSize:70},
  depth:.1,bevel:{size:.006,thickness:.008,segments:1},blur:1,bloom:.08,
  sfx:{enter:'whoosh',accent:'swish'},timing:{lead:.12,inDur:.42,outDur:.26,stagger:.02,hold:.3,land:.2}},
 stack:{id:'stack',face:{font:'montserrat',weight:900},uppercase:true,tracking:-.01,
  palette:{color:'#FFFFFF',accent:'#FF4FD8',side:'#3A0CA3'},group:G(2,14,2.6),
  layout:{fill:.84,maxLines:2,lineHeight:1,accentScale:1.2,zones:['center','upper','lower'],mode:'stack',maxSize:200,minSize:64},
  depth:.08,bevel:{size:.006,thickness:.008,segments:1},blur:.5,bloom:.1,
  sfx:{enter:'whoosh',accent:'riser'},timing:{lead:.16,inDur:.75,outDur:.36,stagger:.03,hold:.45,land:.35}},
 holo:{id:'holo',face:{font:'golos',weight:800},uppercase:true,tracking:.02,
  palette:{color:'#C8F7FF',accent:'#7CF7FF',side:'#4B6BFF'},group:G(3,18,2.6),
  layout:{fill:.86,maxLines:3,lineHeight:1.04,accentScale:1.28,zones:['center','lower','upper'],mode:'stack',maxSize:190,minSize:60},
  depth:.2,bevel:{size:.012,thickness:.014,segments:2},blur:.35,bloom:.85,
  sfx:{enter:'glitch',accent:'glitch'},timing:{lead:.12,inDur:.6,outDur:.32,stagger:.03,hold:.4,land:.28}},
};
export const MINIMAL_ORDER:StyleId[]=['rise','cascade','focus','marker','flap','decode'];
export const BOLD_ORDER:StyleId[]=['monumental','chrome','brutal','tunnel','shatter','editorial','inflate','velocity','stack','holo'];
export const STYLE_ORDER:StyleId[]=[...MINIMAL_ORDER,...BOLD_ORDER];

/** The editable values: user font and colours replace the style's own; the rest stays the style's design. */
export function resolveStyle(id:StyleId,settings:MotionSettings,role:'rail'|'embed'='embed'):StyleDef{
 const base=STYLES[id];
 const font=settings.font!=='auto'?settings.font as FontId:null;
 const swap=(f?:Face)=>f&&font?{...f,font}:f;
 const def:StyleDef={...base,face:swap(base.face)!,accentFace:swap(base.accentFace),smallFace:base.smallFace&&id==='editorial'?swap(base.smallFace):base.smallFace,
  palette:{...base.palette,color:settings.color||base.palette.color,accent:settings.accent||base.palette.accent},layout:{...base.layout}};
 if(role==='rail'&&!base.minimal){
  // The verbatim rail of Smart Cinematic: same system, quieter and smaller, so peaks can stand out.
  def.layout={...def.layout,fill:Math.min(def.layout.fill,.8),maxSize:Math.min(def.layout.maxSize,118),minSize:48,zones:['lower','upper','center'],accentScale:Math.min(def.layout.accentScale,1.18)};
  def.depth=def.depth*.7;def.blur=def.blur*.7;
 }
 return def;
}
