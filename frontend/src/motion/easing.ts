// Easing and physics as pure functions of time: any frame can be computed without its predecessors.
export const clamp=(v:number,lo=0,hi=1)=>Math.min(hi,Math.max(lo,v));
export const lerp=(a:number,b:number,t:number)=>a+(b-a)*t;
export const progress=(t:number,start:number,duration:number)=>duration<=0?(t>=start?1:0):clamp((t-start)/duration);
export const expoOut=(t:number)=>t>=1?1:1-Math.pow(2,-10*t);
export const expoIn=(t:number)=>t<=0?0:Math.pow(2,10*t-10);
export const power4Out=(t:number)=>1-Math.pow(1-t,4);
export const power4In=(t:number)=>t*t*t*t;
export const power3In=(t:number)=>t*t*t;
export const power3Out=(t:number)=>1-Math.pow(1-t,3);
export const sineInOut=(t:number)=>-(Math.cos(Math.PI*t)-1)/2;
export const backOut=(t:number,s=1.70158)=>1+(s+1)*Math.pow(t-1,3)+s*Math.pow(t-1,2);
/** Slow-fast-slow group slide (ramp 20% / burst 18% / long tail 62%), the "nudge curve". */
export const nudge=(t:number)=>{t=clamp(t);if(t<.2)return .1*power3In(t/.2);if(t<.38)return .1+.65*((t-.2)/.18);return .75+.25*power4Out((t-.38)/.62)};
/** Damped spring step response, analytic: x(0)=0 → 1. `freq` in Hz, `damping` ζ (<1 overshoots). */
export function spring(t:number,freq=2,damping=.45){
 if(t<=0)return 0;
 const w=2*Math.PI*freq;
 if(damping>=1)return 1-Math.exp(-w*t)*(1+w*t);
 const wd=w*Math.sqrt(1-damping*damping);
 return 1-Math.exp(-damping*w*t)*(Math.cos(wd*t)+damping*w/wd*Math.sin(wd*t));
}
/** Velocity of the spring (for squash & stretch). */
export function springVelocity(t:number,freq=2,damping=.45){const h=1/240;return (spring(t+h,freq,damping)-spring(t-h,freq,damping))/(2*h)}
/** Smooth deterministic noise in [-1,1] (sum of incommensurate sines), used for camera shake and drift. */
export const wobble=(t:number,seed:number)=>(Math.sin(t*6.1+seed*12.9)*.5+Math.sin(t*10.7+seed*78.2)*.3+Math.sin(t*17.3+seed*37.1)*.2);
