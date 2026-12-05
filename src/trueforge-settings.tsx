import {useCallback,useEffect,useRef,useState} from 'react'

type RuntimeStatus={state:string,message:string,checkedAt:string,model?:string,sessionId?:string,turnId?:string,retryAfterSeconds?:number}
const labels:Record<string,string>={
 authenticated:'MCP connector authenticated',missing_connector:'Connector missing',invalid_credentials:'Connector credentials missing',
 mcp_unauthorized:'Bridge HTTP 401',runtime_unauthorized:'Runtime authentication failed',incompatible_runtime:'Incompatible runtime API',
 network_failure:'Network failure',connector_or_api_missing:'Connector API unavailable',wrong_tool:'Approval tool missing',check_failed:'Connector check failed',
 overloaded:'Model overloaded',iteration_limit:'Iteration limit reached',transient_connection:'Provider connection failed',
 reachable:'Runtime reachable',verified:'Test agent verified',disabled:'Disabled',unreachable:'Runtime unavailable',
 unauthorized:'Authorization failed',invalid_configuration:'Invalid settings',rate_limited:'Rate limited',
 timeout:'Timed out',protocol_error:'Unsupported runtime response',runtime_error:'Runtime error',
 model_error:'Model error',action_required:'Action required',no_model:'No model configured',
 model_not_found:'Configured model unavailable',choose_model:'Model selection required',request_error:'PulsePilot request failed'
}

export function TrueForgeRuntime({token,investigationEnabled,nativeEnabled}:{token:string,investigationEnabled:boolean,nativeEnabled?:boolean}){
 const [connection,setConnection]=useState<RuntimeStatus>()
 const [invocation,setInvocation]=useState<RuntimeStatus>()
 const [connector,setConnector]=useState<RuntimeStatus>()
 const [busy,setBusy]=useState<'check'|'test'|'connector'>()
 const pending=useRef<AbortController|null>(null)
 const request=useCallback(async(kind:'check'|'test'|'connector')=>{
  if(pending.current)return
  const controller=new AbortController()
  pending.current=controller
  setBusy(kind)
  if(kind==='test')setInvocation(undefined)
  const update=kind==='check'?setConnection:kind==='test'?setInvocation:setConnector
  try{
   const response=await fetch('/api/trueforge/'+(kind==='check'?'status':kind==='test'?'test':'approval-check'),{
    signal:controller.signal,
    ...(kind!=='check'?{method:'POST',headers:{'Content-Type':'application/json','X-Pulse-Token':token},body:'{}'}:{})
   })
   if(!response.ok)throw new Error('Request failed')
   const status:RuntimeStatus=await response.json()
   if(!controller.signal.aborted)update(status)
  }catch{
   if(!controller.signal.aborted)update({state:'request_error',message:'PulsePilot could not complete the runtime check. Try again.',checkedAt:new Date().toISOString()})
  }finally{
   if(pending.current===controller){pending.current=null;setBusy(undefined)}
  }
 },[token])
 useEffect(()=>{
  void request('check')
  return ()=>{pending.current?.abort();pending.current=null}
 },[request])

 const renderStatus=(status:RuntimeStatus)=>(
  <div className="record runtime-status">
   <div>
    <strong className={status.state==='reachable'||status.state==='verified'||status.state==='authenticated'?'green':status.state==='disabled'?'muted':'amber'}>
     {labels[status.state]||'Unknown status'}
    </strong>
    <p>{status.message}</p>
    {status.model&&<p>Model <code>{status.model}</code></p>}
    {status.sessionId&&<p>Session <code>{status.sessionId}</code></p>}
    {status.retryAfterSeconds&&<p>Retry in approximately {status.retryAfterSeconds} seconds.</p>}
   </div>
   <small>{new Date(status.checkedAt).toLocaleTimeString()}</small>
  </div>
 )
 return <section className="panel-body" aria-label="TrueForge runtime">
  <h3>Runtime connection</h3>
  <div className="runtime-statuses" role="status" aria-live="polite">
   {busy==='check'?<p className="muted">Checking runtime…</p>:connection&&renderStatus(connection)}
   {busy==='test'?<p className="muted">Running the test agent…</p>:invocation&&renderStatus(invocation)}
   {busy==='connector'?<p className="muted">Checking MCP credentials…</p>:connector&&renderStatus(connector)}
  </div>
  <div className="actions">
   <button className="button secondary" disabled={!!busy} onClick={()=>void request('check')}>Check connection</button>
   <button className="button secondary" disabled={!!busy||!token||connection?.state!=='reachable'} onClick={()=>void request('test')}>Run test agent</button>
   {nativeEnabled&&<button className="button secondary" disabled={!!busy||!token} onClick={()=>void request('connector')}>Check approval connector</button>}
  </div>
  <p className="muted"><strong>Incident mode:</strong> {investigationEnabled?'TrueForge investigation with deterministic fallback.':'Deterministic simulation (fallback).'} The test agent runs independently of the incident workflow.</p>
 </section>
}
