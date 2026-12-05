import {useEffect,useId,useRef,useState} from 'react'
import {Check,ChevronDown,Terminal} from 'lucide-react'

const modes=['Simulation Mode','Live Monitoring'] as const
export function WorkspaceSelector({live,select,expand}:{live:boolean,select:(live:boolean)=>void,expand:()=>void}){
 const current=modes[live?1:0]
 const [open,setOpen]=useState(false)
 const root=useRef<HTMLDivElement>(null)
 const button=useRef<HTMLButtonElement>(null)
 const id=useId()
 useEffect(()=>{
  if(!open)return
  const outside=(event:PointerEvent)=>{
   if(event.target instanceof Node&&!root.current?.contains(event.target))setOpen(false)
  }
  document.addEventListener('pointerdown',outside)
  return ()=>document.removeEventListener('pointerdown',outside)
 },[open])
 return <div className="workspace-selector" ref={root}
  onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))setOpen(false)}}
  onKeyDown={event=>{
   if(event.key==='Escape'&&open){
    event.preventDefault();event.stopPropagation();setOpen(false);button.current?.focus()
   }
  }}>
  <button className="workspace" type="button" ref={button} aria-label={'Operations console, '+current}
   aria-expanded={open} aria-controls={id} onClick={()=>{expand();setOpen(!open)}}>
   <span className="workspace-icon"><Terminal size={16}/></span>
   <span className="workspace-copy"><strong>Operations console</strong><small>{current}</small></span>
   <ChevronDown size={15} aria-hidden="true"/>
  </button>
  <div id={id} role="group" aria-label="Workspace modes" className="workspace-options" hidden={!open}>
   {modes.map((mode,index)=><button key={mode} type="button" aria-pressed={mode===current} onClick={()=>{
    setOpen(false);select(index===1);button.current?.focus()
   }}><span>{mode}</span>{mode===current&&<Check size={16} aria-hidden="true"/>}</button>)}
  </div>
 </div>
}
