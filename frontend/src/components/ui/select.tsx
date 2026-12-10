import * as React from 'react';
import {createPortal} from 'react-dom';
import {Check,ChevronDown} from 'lucide-react';

// Drop-in replacement for a native <select>: same value/onChange/children(<option>) contract, so call sites keep
// reading e.target.value. The list is a raised popover rendered next to the nearest open <dialog> (top layer) or
// in <body>, positioned against the trigger and flipped upwards when there is no room below.
type Option={value:string;label:React.ReactNode;text:string;disabled:boolean};
type ChangeEvent={target:{value:string};currentTarget:{value:string}};
export type SelectProps=Omit<React.HTMLAttributes<HTMLButtonElement>,'onChange'|'children'>&{
 value?:string|number;onChange?:(e:ChangeEvent)=>void;disabled?:boolean;children?:React.ReactNode;
};

const textOf=(node:React.ReactNode):string=>{
 if(node==null||typeof node==='boolean')return '';
 if(typeof node==='string'||typeof node==='number')return String(node);
 if(Array.isArray(node))return node.map(textOf).join('');
 if(React.isValidElement(node))return textOf((node.props as any).children);
 return '';
};
function collect(children:React.ReactNode,out:Option[]=[]):Option[]{
 React.Children.forEach(children,child=>{
  if(!React.isValidElement(child))return;
  const props:any=child.props;
  if(child.type==='option'){const text=textOf(props.children);out.push({value:String(props.value??text),label:props.children,text,disabled:!!props.disabled})}
  else if(child.type==='optgroup'||child.type===React.Fragment)collect(props.children,out);
 });
 return out;
}

let uid=0;
export function Select({value,onChange,disabled,children,className,id,style,...rest}:SelectProps){
 const options=collect(children);
 const index=options.findIndex(o=>o.value===String(value??''));
 const current=options[index]??options[0];
 const [open,setOpen]=React.useState(false),[active,setActive]=React.useState(0),[box,setBox]=React.useState<{left:number;top?:number;bottom?:number;width:number;maxHeight:number}|null>(null);
 const trigger=React.useRef<HTMLButtonElement>(null),list=React.useRef<HTMLDivElement>(null),typed=React.useRef({text:'',at:0});
 const listId=React.useMemo(()=>'select-list-'+(++uid),[]);
 const triggerId=id??listId+'-trigger';
 const place=React.useCallback(()=>{
  const r=trigger.current?.getBoundingClientRect();if(!r)return;
  const below=innerHeight-r.bottom-12,above=r.top-12,want=Math.min(320,options.length*38+12);
  const up=below<Math.min(want,200)&&above>below;
  setBox({left:Math.min(r.left,innerWidth-Math.max(r.width,180)-8),width:Math.max(r.width,180),maxHeight:Math.max(120,Math.min(320,up?above:below)),...(up?{bottom:innerHeight-r.top+6}:{top:r.bottom+6})});
 },[options.length]);
 const show=()=>{if(disabled||!options.length)return;place();setActive(Math.max(0,index));setOpen(true)};
 const close=(focus=true)=>{setOpen(false);if(focus)trigger.current?.focus({preventScroll:true})};
 const pick=(o:Option)=>{if(o.disabled)return;close();if(o.value!==String(value??''))onChange?.({target:{value:o.value},currentTarget:{value:o.value}})};
 React.useEffect(()=>{
  if(!open)return;
  list.current?.focus({preventScroll:true});
  const outside=(e:PointerEvent)=>{const t=e.target as Node;if(!list.current?.contains(t)&&!trigger.current?.contains(t))close(false)};
  const reflow=(e:Event)=>{if(list.current?.contains(e.target as Node))return;place()};
  document.addEventListener('pointerdown',outside,true);addEventListener('resize',place);addEventListener('scroll',reflow,true);
  return()=>{document.removeEventListener('pointerdown',outside,true);removeEventListener('resize',place);removeEventListener('scroll',reflow,true)};
 },[open,place]);
 React.useEffect(()=>{if(open)list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({block:'nearest'})},[open,active]);
 const move=(step:number)=>{let next=active;for(let n=0;n<options.length;n++){next=(next+step+options.length)%options.length;if(!options[next].disabled)break}setActive(next)};
 const onListKey=(e:React.KeyboardEvent)=>{
  const k=e.key;
  if(k==='Escape'){e.preventDefault();e.stopPropagation();close();return}
  if(k==='Tab'){close(false);return}
  if(k==='ArrowDown'||k==='ArrowUp'){e.preventDefault();move(k==='ArrowDown'?1:-1);return}
  if(k==='Home'||k==='End'){e.preventDefault();setActive(k==='Home'?0:options.length-1);return}
  if(k==='Enter'||k===' '){e.preventDefault();const o=options[active];if(o)pick(o);return}
  if(k.length===1){
   const now=Date.now(),t=typed.current;t.text=(now-t.at<700?t.text:'')+k.toLowerCase();t.at=now;
   const found=options.findIndex(o=>!o.disabled&&o.text.toLowerCase().startsWith(t.text));if(found>=0)setActive(found);
  }
 };
 const onTriggerKey=(e:React.KeyboardEvent)=>{if(['ArrowDown','ArrowUp','Enter',' '].includes(e.key)){e.preventDefault();show()}};
 const host=open&&box?(trigger.current?.closest('dialog[open]')??document.body):null;
 return <>
  <button {...rest} id={triggerId} ref={trigger} type="button" style={style} className={'select'+(className?' '+className:'')} disabled={disabled}
   aria-haspopup="listbox" aria-expanded={open} aria-controls={open?listId:undefined}
   onClick={()=>open?close():show()} onKeyDown={onTriggerKey}>
   <span className="select-value">{current?.label}</span><ChevronDown size={15} className="select-chevron" aria-hidden="true"/>
  </button>
  {host&&createPortal(<div ref={list} id={listId} role="listbox" aria-labelledby={triggerId} tabIndex={-1} className={'select-popover'+(box!.bottom!==undefined?' up':'')}
   aria-activedescendant={`${listId}-${active}`} onKeyDown={onListKey}
   style={{left:box!.left,top:box!.top,bottom:box!.bottom,minWidth:box!.width,maxHeight:box!.maxHeight}}>
   {options.map((o,i)=><div key={o.value+i} id={`${listId}-${i}`} data-index={i} role="option" aria-selected={o.value===current?.value} aria-disabled={o.disabled||undefined}
    className={'select-option'+(i===active?' active':'')} onPointerEnter={()=>!o.disabled&&setActive(i)} onClick={()=>pick(o)}>
    <span>{o.label}</span>{o.value===current?.value&&<Check size={15} aria-hidden="true"/>}
   </div>)}
  </div>,host)}
 </>;
}
