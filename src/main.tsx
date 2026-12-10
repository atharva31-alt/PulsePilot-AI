import {lazy,Suspense,useCallback,useEffect,useState} from 'react'
import {createRoot} from 'react-dom/client'
import {Activity,Bell,BookOpen,Bot,ChevronLeft,ChevronRight,CircleAlert,Command,FileBarChart2,FlaskConical,GitFork,LayoutDashboard,Maximize,Menu,Moon,PanelLeftClose,Plus,Radio,Search,Settings as SettingsIcon,ShieldCheck,Sun,Wifi,Zap} from 'lucide-react'
import {motion,useReducedMotion} from 'framer-motion'
import '@fontsource/inter/latin-400.css'
import '@fontsource/inter/latin-500.css'
import '@fontsource/inter/latin-600.css'
import '@fontsource/inter/latin-700.css'
import '@fontsource/jetbrains-mono/latin-400.css'
import './styles.css'
import type {ApprovalMode,Incident,Snapshot} from './model'
import {Badge,Modal,Timeline} from './ui'
import {WorkspaceSelector} from './workspace-selector'
import {Monitoring} from './monitoring'
import {Overview} from './overview'
import {Approvals,Detail,IncidentList,MemoryScreen,Observability,Reports,Sandbox,Settings,type Preferences} from './screens'
const Workflow=lazy(()=>import('./workflow').then(module=>({default:module.Workflow})))

const pages=[
 ['Overview',LayoutDashboard,'Monitor service health, incidents, and agent activity.'],
 ['Connected Services',Radio,'Monitor public websites and review connection health.'],
 ['Live Overview',Activity,'Track public availability and recent HTTP observations.'],
 ['Monitoring Incidents',CircleAlert,'Review observed outages and recovery.'],
 ['Incidents',CircleAlert,'Investigate synthetic incidents and trace the evidence behind each decision.'],
 ['Live Agent Workflow',GitFork,'Follow specialized agents from the initial alert to verified recovery.'],
 ['Observability',Activity,'Explore synthetic telemetry, deployment events, and service logs.'],
 ['Approval Center',ShieldCheck,'Review tested remediation plans and record operator decisions.'],
 ['Sandbox',FlaskConical,'Inspect candidate fixes and their results in isolated synthetic state.'],
 ['Incident Memory',BookOpen,'Search prior incidents, fixes, and lessons learned.'],
 ['Reports',FileBarChart2,'Review completed investigations and export recovery evidence.'],
 ['Settings',SettingsIcon,'Configure simulation timing, fault injection, and appearance.']
] as const
const slug=(name:string)=>name.toLowerCase().replaceAll(' ','-')
const readHash=()=>location.hash.slice(1)||'overview'
const defaults:Preferences={speed:1,timeout:180,failure:'none'}
function storedPreferences(){
 try{return {...defaults,...JSON.parse(localStorage.getItem('pulse-preferences')||'{}')}}catch{return defaults}
}
function Logo(){return <div className="logo-mark"><svg width="25" height="25" viewBox="0 0 28 28" fill="none" aria-hidden="true"><path d="M14 2.6 24 6v7.4c0 5-4.3 9-10 11.8-5.7-2.8-10-6.8-10-11.8V6l10-3.4Z" stroke="currentColor" strokeWidth="1.45"/><path d="M3 14h5.5l2.7-4.9 3.6 9 2.5-5.1H25" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round"/></svg></div>}
function App(){
 const [route,setRoute]=useState(readHash)
 const [state,setState]=useState<Snapshot>()
 const [token,setToken]=useState('')
 const [connected,setConnected]=useState(false)
 const [loadError,setLoadError]=useState('')
 const [theme,setTheme]=useState(localStorage.getItem('pulse-theme')||'dark')
 const [preferences,setPreferences]=useState(storedPreferences)
 const [collapsed,setCollapsed]=useState(false)
 const [mobile,setMobile]=useState(false)
 const [popover,setPopover]=useState('')
 const [scenario,setScenario]=useState('checkout')
 const [approvalMode,setApprovalMode]=useState<ApprovalMode>()
 const nativeEnabled=state?.nativeApprovalStatus==='unverified'||state?.nativeApprovalStatus==='verified'
 const selectedApprovalMode=approvalMode??(nativeEnabled?'native':'local')
 const [query,setQuery]=useState('')
 const [toast,setToast]=useState('')
 const [busy,setBusy]=useState(false)
 const [seen,setSeen]=useState(0)
 const [retry,setRetry]=useState(0)
 const reduced=useReducedMotion()
 useEffect(()=>{
  if(!mobile)return
  const opener=document.activeElement as HTMLElement
  const previous=document.body.style.overflow
  document.body.style.overflow='hidden'
  const drawer=document.querySelector<HTMLElement>('.sidebar')
  drawer?.querySelector<HTMLElement>('.drawer-close')?.focus()
  const key=(e:KeyboardEvent)=>{
   if(e.defaultPrevented)return
   if(e.key==='Escape'){e.preventDefault();setMobile(false)}
   if(e.key!=='Tab'||!drawer)return
   const buttons=[...drawer.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],select,input,[tabindex="0"]')].filter(el=>el.offsetParent!==null)
   const first=buttons[0],last=buttons.at(-1)
   if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus()}
   else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus()}
  }
  const wide=matchMedia('(min-width: 801px)')
  const closeWide=()=>{if(wide.matches)setMobile(false)}
  wide.addEventListener('change',closeWide)
  window.addEventListener('keydown',key)
  return ()=>{document.body.style.overflow=previous;wide.removeEventListener('change',closeWide);window.removeEventListener('keydown',key);opener?.focus()}
 },[mobile])
 useEffect(()=>{const onHash=()=>setRoute(readHash());window.addEventListener('hashchange',onHash);return ()=>window.removeEventListener('hashchange',onHash)},[])
 useEffect(()=>{document.documentElement.dataset.theme=theme;localStorage.setItem('pulse-theme',theme)},[theme])
 useEffect(()=>{localStorage.setItem('pulse-preferences',JSON.stringify(preferences))},[preferences])
 useEffect(()=>{
  const key=(e:KeyboardEvent)=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();setQuery('');setPopover(p=>p==='command'?'':'command')}}
  window.addEventListener('keydown',key);return ()=>window.removeEventListener('keydown',key)
 },[])
 useEffect(()=>{
  const controller=new AbortController()
  let stream:EventSource
  fetch('/api/state',{signal:controller.signal}).then(async r=>{const body=await r.json();if(!r.ok)throw Error(body.error||'Could not reach the simulation server');return body}).then((data:Snapshot)=>{
   if(controller.signal.aborted)return
   setState(data);setToken(data.token||'');setLoadError('')
   stream=new EventSource('/api/events')
   stream.onmessage=e=>{setState(JSON.parse(e.data));setConnected(true)}
   stream.addEventListener('workspace-expired',()=>{stream?.close();setConnected(false);setRetry(value=>value+1)})
   stream.onerror=()=>setConnected(false)
  }).catch(e=>{if(!controller.signal.aborted)setLoadError(e.message)})
  return ()=>{controller.abort();stream?.close()}
 },[retry])
 useEffect(()=>{if(!toast)return;const timer=setTimeout(()=>setToast(''),3400);return ()=>clearTimeout(timer)},[toast])
 const go=useCallback((target:string)=>{
  const [name,params]=target.split('?')
  const next=slug(name)+(params?'?'+params:'')
  location.hash=next;setRoute(next);setMobile(false);window.scrollTo(0,0)
 },[])
 const open=(id:string)=>go('Incident?id='+encodeURIComponent(id))
 const notify=(message:string)=>setToast(message)
 async function post(url:string,data:unknown){
  const response=await fetch('/api/'+url,{method:'POST',headers:{'Content-Type':'application/json','X-Pulse-Token':token},body:JSON.stringify(data)})
  const body=await response.json()
  if(!response.ok)throw Error(body.error||'Request failed')
  return body
 }
 const launch=async()=>{
  if(!Number.isInteger(preferences.timeout)||preferences.timeout<1||preferences.timeout>3600){notify('Set an approval timeout between 1 and 3,600 seconds.');return}
  setBusy(true)
  try{const {id}=await post('incidents',{...preferences,scenario,approvalMode:nativeEnabled?selectedApprovalMode:'local'});setPopover('');go('Live Agent Workflow?id='+id);notify('Simulation started')}
  catch(error){notify(error instanceof Error?error.message:'Request failed')}finally{setBusy(false)}
 }
 const decide=async(i:Incident,action:string,note:string)=>{
  if(!i.proposal)return
  try{await post('incidents/'+i.id+'/approval',{action,proposalId:i.proposal.id,approvalId:i.nativeApproval?.approvalId,note});notify('Decision recorded');if(action==='approve')go('Live Agent Workflow?id='+i.id)}
  catch(error){notify(error instanceof Error?error.message:'Request failed')}
 }
 const toggleTheme=()=>setTheme(theme==='dark'?'light':'dark')
 const showLaunch=()=>setPopover('simulate')
 const [path,params]=route.split('?')
 const args=new URLSearchParams(params)
 const live=['connected-services','live-overview','monitoring-incidents'].includes(path)
 const visiblePages=pages.filter(([name])=>live?['Connected Services','Live Overview','Monitoring Incidents'].includes(name):!['Live Overview','Monitoring Incidents'].includes(name))
 const page=pages.find(([name])=>slug(name)===path)||pages[0]
 const id=args.get('id')
 const selected=state?.incidents.find(i=>i.id===id)||(!id?state?.incidents[0]:undefined)
 const report=state?.incidents.find(i=>i.id===id&&i.report)||(!id?state?.incidents.find(i=>i.report):undefined)
 const navName=path==='incident'?'Incidents':page[0]
 const events=live?[]:state?.incidents.flatMap(i=>i.timeline).sort((a,b)=>a.time.localeCompare(b.time))||[]
 const commands=[...(live?[]:[['Simulate Incident',Zap] as const]),...visiblePages]
  .filter(([name])=>name.toLowerCase().includes(query.trim().toLowerCase()))
 const executeCommand=(name:string)=>{
  if(name==='Simulate Incident')showLaunch()
  else{go(name);setPopover('')}
 }
 const pending=state?.incidents.filter(i=>i.status==='awaiting_approval').length||0
 const pick=(records:Incident[],value?:string)=>records.length>0&&<label className="inline muted"><span>Incident</span><select aria-label="Select incident" value={value||''} onChange={e=>go(page[0]+'?id='+e.target.value)}>{!value&&<option value="">Select incident</option>}{records.map(i=><option key={i.id} value={i.id}>{i.title} · {i.id}</option>)}</select></label>
 let content
 if(live)content=<Monitoring key={path} publicMonitorUrls={state?.publicMonitorUrls} page={page[0]} id={args.get('id')} token={token} go={go}/>
 else if(state){
  if(path==='incident')content=selected?<Detail key={selected.id} incident={selected} baseline={state.baseline} go={go} notify={notify}/>:<div className="panel panel-body">Incident unavailable. <button className="text-button" onClick={()=>go('Incidents')}>Return to incidents</button></div>
  else switch(page[0]){
   case 'Incidents':content=<IncidentList state={state} open={open} launch={showLaunch}/>;break
   case 'Live Agent Workflow':content=<><div className="view-toolbar">{pick(state.incidents,selected?.id)}{selected&&<div className="actions"><button className="button secondary" onClick={()=>open(selected.id)}>Incident details</button>{selected.status==='awaiting_approval'&&<button className="button primary" onClick={()=>go('Approval Center')}>Review approval</button>}{selected.report&&<button className="button primary" onClick={()=>go('Reports?id='+selected.id)}>View report</button>}</div>}</div><Suspense fallback={<div className="panel panel-body">Loading workflow canvas…</div>}><Workflow key={selected?.id} incident={selected}/></Suspense></>;break
   case 'Observability':content=<Observability key={route} state={state} initial={args.get('service')||''} notify={notify}/>;break
   case 'Approval Center':content=<Approvals incidents={state.incidents} decide={decide}/>;break
   case 'Sandbox':content=<><div className="view-toolbar">{pick(state.incidents,selected?.id)}</div><Sandbox incident={selected}/></>;break
   case 'Incident Memory':content=<MemoryScreen key={route} state={state} initial={args.get('search')||''}/>;break
   case 'Reports':content=<><div className="view-toolbar">{pick(state.incidents.filter(i=>i.report),report?.id)}</div><Reports incident={report}/></>;break
   case 'Settings':content=<Settings publicDemo={state.publicDemo} token={token} nativeApprovalStatus={state.nativeApprovalStatus} nativeSubagentsStatus={state.nativeSubagentsStatus} nativeMemoryStatus={state.nativeMemoryStatus} investigationEnabled={!!state.trueForgeInvestigationEnabled} preferences={preferences} setPreferences={setPreferences} theme={theme} toggleTheme={toggleTheme} reset={()=>setPopover('reset')} guide={()=>setPopover('guide')}/>;break
   default:content=<Overview state={state} go={go} open={open}/>
  }
 }
 return <div className={'app-shell '+(collapsed?'sidebar-collapsed':'')+(mobile?' sidebar-open':'')}>
  {mobile&&<button aria-label="Close navigation" className="nav-scrim" onClick={()=>setMobile(false)}/>}
  <aside className="sidebar" aria-label="Primary" role={mobile?'dialog':undefined} aria-modal={mobile||undefined}><button className="icon-button drawer-close" aria-label="Close navigation drawer" onClick={()=>setMobile(false)}>×</button>
   <button className="brand" onClick={()=>go(live?'Live Overview':'Overview')} title="PulsePilot AI overview"><Logo/><span><strong>PulsePilot<span> AI</span></strong><small>INCIDENT RESPONSE</small></span></button>
   <WorkspaceSelector key={String(live)+String(mobile)} live={live} expand={()=>setCollapsed(false)}
    select={next=>{if(next!==live)go(next?'Live Overview':'Overview')}}/>
   <nav className="navigation" aria-label="Main navigation"><div className="nav-label">WORKSPACE</div>{visiblePages.map(([name,Icon])=><div key={name}>{name==='Incident Memory'&&<div className="nav-label second-label">KNOWLEDGE & SYSTEM</div>}<button title={name} className={navName===name?'active':''} aria-current={navName===name?'page':undefined} onClick={()=>go(name)}><Icon size={17}/><span>{name}</span>{name==='Approval Center'&&pending>0&&<b>{pending}</b>}</button></div>)}</nav>
   <div className="sidebar-bottom"><button className="collapse" onClick={()=>setCollapsed(!collapsed)} title={collapsed?'Expand sidebar':'Collapse sidebar'}><PanelLeftClose size={16}/><span>Collapse sidebar</span></button></div>
  </aside>
  <div className="workspace-body" inert={mobile}>
   <header className="topbar"><div className="breadcrumbs"><button className="icon-button mobile-menu" aria-label="Open navigation" onClick={()=>setMobile(true)}><Menu size={22}/></button><span className="breadcrumb-root">Workspace</span><ChevronRight size={14}/><strong>{path==='incident'?'Incident detail':page[0]}</strong></div>
    <div className="top-actions"><button className="command" onClick={()=>{setQuery('');setPopover('command')}} aria-label="Open command palette"><Search size={16}/><span>Search anything…</span><kbd><Command size={11}/> K</kbd></button><span className="top-divider"/>{!live&&<button className="icon-button bell" aria-label="Notifications" onClick={()=>{setPopover('notifications');setSeen(events.length)}}><Bell size={19}/>{events.length>seen&&<i/>}</button>}<button className="icon-button" aria-label="Toggle color theme" onClick={toggleTheme}>{theme==='dark'?<Sun size={19}/>:<Moon size={19}/>}</button>{!live&&<button className="avatar" title="Operator" aria-label="Operator demo guide" onClick={()=>setPopover('guide')}>OP</button>}</div>
   </header>
   <main>
    <div className="page-head"><div><div className="page-kicker"><span className={'status-dot '+(connected?'':'offline')}/>{connected?'CONNECTED':'CONNECTING'} {state?.publicDemo&&<><span> / </span> PUBLIC DEMO</>} <span> / </span> {live?'LIVE MONITORING':state?.trueForgeInvestigationEnabled?'TRUEFORGE INVESTIGATION + SIMULATION':state?.modelEnabled?'SIMULATION + OLLAMA BRIEFING':'SIMULATION MODE'}</div><h1>{path==='incident'?'Incident detail':page[0]==='Overview'?'Operations overview':page[0]}</h1><p>{path==='incident'?'Inspect evidence, agent activity, and remediation.':page[2]}</p></div>
     <div className="header-actions">{path==='incident'&&<button className="button secondary" onClick={()=>go('Incidents')}><ChevronLeft size={16}/>Incidents</button>}{!live&&<button className="button primary launch" onClick={showLaunch} disabled={!state}><Zap size={17}/>Simulate Incident</button>}</div>
    </div>
    {loadError?<div className="panel panel-body"><p role="alert">{loadError}</p><button className="button secondary" onClick={()=>setRetry(retry+1)}>Reconnect</button></div>:!state?<div className="skeletons" aria-label="Loading dashboard"><div/><div/><div/></div>:<motion.div className="page-content" key={path} initial={reduced?false:{opacity:.75,y:4}} animate={{opacity:1,y:0}} transition={{duration:.16}}>{content}</motion.div>}
    <footer><span><Logo/>PulsePilot AI</span><span><Wifi size={14}/>{connected?'Live feed connected':'Reconnecting'}</span></footer>
   </main>
  </div>
  {popover&&<Modal key={popover} title={popover==='simulate'?'Simulate incident':popover==='command'?'Command palette':popover==='notifications'?'Notifications':popover==='reset'?'Reset simulation data':'PulsePilot AI demo guide'} close={()=>setPopover('')}>
   {popover==='simulate'&&<><p className="muted">Choose a synthetic scenario to start the investigation.</p><div className="scenario-list" role="radiogroup" aria-label="Scenario">{state?.scenarios.map(s=><label key={s.id} className={'scenario '+(scenario===s.id?'selected':'')}><input type="radio" name="scenario" checked={scenario===s.id} onChange={()=>setScenario(s.id)}/><span><strong>{s.title}</strong><small>{s.service}</small></span><Badge value={s.severity}/></label>)}</div>{nativeEnabled&&<label className="field">Approval provider<select value={selectedApprovalMode} onChange={e=>setApprovalMode(e.target.value as ApprovalMode)}><option value="native">TrueForge native</option><option value="local">Local demo approval</option></select></label>}<div className="simulation-options"><label className="field">Speed<select value={preferences.speed} onChange={e=>setPreferences({...preferences,speed:Number(e.target.value)})}><option value="0.45">Accelerated</option><option value="1">Quick</option><option value="26">Presentation</option></select></label><span className="muted">{preferences.timeout}s approval window</span></div><details className="simulation-advanced">
    <summary>Advanced simulation settings{preferences.failure!=='none'&&' · failure injection on'}</summary>
    <label className="field">Failure injection<select value={preferences.failure} onChange={e=>setPreferences({...preferences,failure:e.target.value})} aria-describedby="simulation-failure-help">
     <option value="none">None</option><option value="tool">Log retrieval failure</option><option value="sandbox">Sandbox validation failure</option><option value="candidate">First candidate fails</option><option value="remediation">Recovery verification failure</option>
    </select></label>
    <p id="simulation-failure-help" className="muted">{({none:'Run the standard scenario.',tool:'The log index fails. Investigation can use a partial log file.',sandbox:'All three candidates fail validation. Approval is blocked.',candidate:'The first candidate fails validation. The workflow tests another candidate.',remediation:'After approval and simulated application, verification fails and the workflow attempts snapshot restoration.'} as Record<string,string>)[preferences.failure]}</p>
    <label className="field">Approval timeout (seconds)<input type="number" min="1" max="3600" value={preferences.timeout} onChange={e=>setPreferences({...preferences,timeout:Number(e.target.value)})}/></label>
   </details><div className="actions end"><button className="button secondary" onClick={()=>setPopover('')}>Cancel</button><button className="button primary" disabled={busy} onClick={launch}><Zap size={16}/>{busy?'Starting…':'Start simulation'}</button></div></>}
   {popover==='command'&&<form className="command-form" onSubmit={event=>{event.preventDefault();if(commands.length)executeCommand(commands[0][0])}}>
    <label className="search-input"><Search size={17}/><input data-dialog-focus aria-label="Search commands" placeholder="Find a screen or action…" value={query} onChange={e=>setQuery(e.target.value)}/></label>
    <div className="command-results">{commands.map(([name,ItemIcon])=><button key={name} type="button" onClick={()=>executeCommand(name)}><ItemIcon size={17}/>{name}<ChevronRight size={14}/></button>)}</div>
    {!commands.length&&<p role="status" className="muted">No matching commands</p>}
   </form>}
   {popover==='notifications'&&<Timeline events={events.slice(-20)} empty="You're all caught up"/>}
   {popover==='reset'&&<><p>Reset removes all simulation runs, reports, recorded decisions, and generated memory. Seeded synthetic history stays available.</p><div className="actions end"><button className="button secondary" onClick={()=>setPopover('')}>Cancel</button><button className="button secondary danger" disabled={busy} onClick={async()=>{setBusy(true);try{await post('reset',{});setPopover('');setSeen(0);go('Overview');notify('Demo reset')}catch(error){notify(error instanceof Error?error.message:'Request failed')}finally{setBusy(false)}}}>Reset demo</button></div></>}
   {popover==='guide'&&<><div className="guide-brand"><Logo/><div><strong>Detect. Diagnose. Resolve.</strong><p>AI-powered incident detection, investigation and response</p></div></div><ol className="guide-list"><li>Start the Checkout API failure scenario.</li><li>Inspect log, metric, and configuration evidence in the live workflow.</li><li>Review the sandbox results and approve the tested configuration rollback.</li><li>Watch the health checks complete, download the report, and open Incident Memory.</li></ol><div className="actions"><button className="button primary" onClick={showLaunch}><Plus size={16}/>Start guided scenario</button><button className="button secondary" onClick={()=>{const request=document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen?.();request?.catch(()=>notify('Fullscreen unavailable'));setPopover('')}}><Maximize size={16}/>Toggle fullscreen</button></div></>}
  </Modal>}
  {toast&&<div className="toast" role="status"><Radio size={17}/>{toast}</div>}
 </div>
}
createRoot(document.getElementById('root')!).render(<App/>)
