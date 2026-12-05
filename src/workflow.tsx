import {createContext,useContext,useEffect,useMemo,useRef,useState} from 'react'
import {Background,Controls,Handle,MarkerType,Position,ReactFlow,useNodesInitialized,useReactFlow,type NodeProps,type Node} from '@xyflow/react'
import {Bot,CodeXml,GitBranch} from 'lucide-react'
import '@xyflow/react/dist/style.css'
import {MemoryEvidence} from './screens'
import {Badge,Empty,Panel,Timeline} from './ui'
import {approvalLabel,format,investigationMode,type AgentNode,type Incident} from './model'

const positions=[[0,76],[244,76],[488,0],[488,152],[732,76],[976,76],[976,310],[732,310],[488,310],[244,310],[0,310],[0,478],[244,478]]
const pairs=[[0,1],[1,2],[1,3],[2,4],[3,4],[4,5],[5,6],[6,7],[7,8],[8,9],[9,10],[10,11],[11,12]]
const AgentStages=createContext<AgentNode[]>([])
const approvalWaiting=(data:AgentNode)=>data.id===9&&['waiting','awaiting_approval'].includes(data.status)
function AgentCard({id}:NodeProps<Node>){
 const data=useContext(AgentStages)[Number(id)]
 const reverse=data.id>=6&&data.id<=10
 const approvalPending=approvalWaiting(data)
 const input=data.id===6||data.id===11?Position.Top:reverse?Position.Right:Position.Left
 const output=data.id===5||data.id===10?Position.Bottom:reverse?Position.Left:Position.Right
 return <div className={'flow-node '+data.status+(approvalPending?' approval-pending':'')}>
  {data.id!==0&&<Handle type="target" position={input}/>}
  <small><Bot size={15}/>{data.agent}</small>
  <strong>{data.title}</strong>
  <div><Badge value={approvalPending?'awaiting_approval':data.status}/>{data.duration!=null&&<span>{(data.duration/1000).toFixed(2)} s</span>}</div>
  {data.id!==12&&<Handle type="source" position={output}/>}
 </div>
}
const nodeTypes={agent:AgentCard}
const fitOptions={maxZoom:1,padding:'26px'} as const
const cancellationExplanation:Record<string,string>={
 'server-execution-timeout':'Runtime execution deadline',
 'client-cancelled':'Client cancelled the turn',
 'cancelled-for-next-turn':'Superseded by a subsequent turn',
 abandoned:'Runtime abandoned the turn'
}
const failureExplanation:Record<string,string>={
 unreachable:'PulsePilot could not reach TrueForge.',
 rate_limited:'The runtime or provider rate-limited the call.',
 quota_unavailable:'The configured model quota was exhausted for this call.',
 model_error:'The model did not return a usable response.',
 invalid_model_output:'The structured response failed validation.',
 iteration_limit:'The runtime reached the configured model iteration limit.',
 delegation_failed:'The delegated finding could not be verified.',
 timeout:'The call timed out.',
 time_budget:'The workflow reached its active reasoning budget.',
 cancelled:'The runtime turn was cancelled.'
}

function InitialFit({container}:{container:React.RefObject<HTMLDivElement|null>}){
 const {fitView}=useReactFlow()
 const initialized=useNodesInitialized()
 const fitted=useRef(false)
 useEffect(()=>{
  const element=container.current
  if(!element||!initialized||fitted.current)return
  let frame=0
  const observer=new ResizeObserver(([entry])=>{
   cancelAnimationFrame(frame)
   if(entry.contentRect.width&&entry.contentRect.height)frame=requestAnimationFrame(()=>{
    if(fitted.current)return
    fitted.current=true
    observer.disconnect()
    void fitView(fitOptions)
   })
  })
  observer.observe(element)
  return ()=>{observer.disconnect();cancelAnimationFrame(frame)}
 },[container,fitView,initialized])
 return null
}
export function Workflow({incident}:{incident?:Incident}){
 const [selected,setSelected]=useState(0)
 const canvas=useRef<HTMLDivElement>(null)
 const stages=incident?.nodes.map(node=>node.title).join('\u0000')
 const nodes=useMemo(()=>stages?.split('\u0000').map((title,id)=>({
  id:String(id),type:'agent',position:{x:positions[id][0],y:positions[id][1]},data:{},draggable:false,ariaLabel:title
 }))??[],[stages])
 if(!incident)return <Panel title="Workflow canvas"><Empty title="No active workflow">Simulate an incident to inspect its agent execution.</Empty></Panel>
 const edges=pairs.map(([source,target])=>{
  const active=incident.nodes[target].status==='running'
  const stroke=active?'var(--flow-active)':incident.nodes[source].status==='completed'?'var(--flow-complete)':'var(--flow-edge)'
  return {id:`${source}-${target}`,source:String(source),target:String(target),type:'smoothstep',animated:active,pathOptions:{offset:12,borderRadius:7},
   style:{stroke,strokeWidth:2.4},markerEnd:{type:MarkerType.ArrowClosed,color:stroke,width:16,height:16}}
 })
 const node=incident.nodes[selected]
 const delegation=incident.investigation?.delegations
 const delegationFallback=incident.investigation?.delegationFallback
 const delegationStatus=delegationFallback?'Local fallback':delegation?.length?format(delegation.at(-1)!.status):incident.status==='investigating'?'Not yet observed':'Skipped · no native child recorded'
 return <><Panel title={incident.title} action={<Badge value={incident.status}/>}>
  <div className="annotation" role="status"><strong>{investigationMode(incident.investigation)}</strong>{incident.investigation?.model&&<code>{incident.investigation.model}</code>}{incident.investigation?.fallbackReason&&<span>{failureExplanation[incident.investigation.fallbackReason]||format(incident.investigation.fallbackReason)}</span>}</div>
  <div className="annotation"><strong>{approvalLabel(incident.approvalMode)}</strong>{incident.nativeApproval&&<span>{format(incident.nativeApproval.status)}{incident.nativeApproval.model&&` · ${incident.nativeApproval.model}`}{incident.nativeApproval.decisionSchedulerWaitMs!=null&&` · ${incident.nativeApproval.decisionSchedulerWaitMs} ms decision queue`}</span>}{incident.nativeApproval?.approvalId&&<code>{incident.nativeApproval.approvalId}</code>}</div>
  {!!incident.investigation?.modelCalls?.length&&<details className="panel-body">
   <summary>TrueForge timing and cancellation</summary>
   {incident.investigation.modelCalls.map(call=><div className="record" key={call.stage}>
    <div><strong>{format(call.stage)} · {format(call.status)}</strong>
     {failureExplanation[call.status]&&<p>{failureExplanation[call.status]}</p>}
     <p>{call.phase&&<>{call.phase} · </>}{call.validationIssue&&<>{format(call.validationIssue)} · </>}{call.elapsedMs!=null&&<>{(call.elapsedMs/1000).toFixed(1)} s elapsed · </>}{(call.timeoutMs/1000).toFixed(1)} s timeout · {((call.remainingMs??call.budgetAtStartMs)/1000).toFixed(1)} s active budget {call.remainingMs==null?'at start':'remaining'}</p>
     {call.turnElapsedMs!=null&&<p>Turn observed for {(call.turnElapsedMs/1000).toFixed(1)} s{call.thinkingLevel&&` · Gemini thinking: ${call.thinkingLevel}`}{call.thinkingBudget!=null&&` · Gemini thinking budget: ${call.thinkingBudget} tokens`}</p>}
     {call.promptBytes!=null&&<p>{call.promptBytes} prompt bytes · {call.responseFormat}{call.sessionCreationMs!=null&&` · session setup ${call.sessionCreationMs} ms`}</p>}
     {call.attempts?.map((attempt,index)=><p key={index}>{attempt.model} · {format(attempt.state)} · {attempt.elapsedMs} ms{attempt.schedulerWaitMs!=null&&` · ${attempt.schedulerWaitMs} ms queued`}{attempt.observedIterations&&` · ${attempt.observedIterations} observed model messages`}</p>)}
     {call.fallbackReason&&<p>Fallback · {format(call.fallbackReason)}</p>}
     {call.iterationLimit!=null&&<p>Iteration allowance {call.iterationLimit} per thread · {call.observedIterations??'unknown'} model calls observed{call.observedParentIterations!=null&&` · parent ${call.observedParentIterations}, child ${call.observedChildIterations??0}`}</p>}
     {call.validationErrors?.map((issue,index)=><p key={index}>Validation <code>{issue.path}</code> · {format(issue.code)}{issue.maximum!=null&&` · max ${issue.maximum}`}{issue.minimum!=null&&` · min ${issue.minimum}`}{issue.expected&&` · expected ${issue.expected}`}{issue.observedSize!=null&&` · observed ${issue.observedSize}`}</p>)}
     {call.recoveryAttempt&&<p>{format(call.recoveryAttempt.kind)} · {format(call.recoveryAttempt.status)}{call.recoveryAttempt.reason&&` · ${format(call.recoveryAttempt.reason)}`}{call.recoveryAttempt.elapsedMs!=null&&` · ${call.recoveryAttempt.elapsedMs} ms`}{call.recoveryAttempt.schedulerWaitMs!=null&&` · ${call.recoveryAttempt.schedulerWaitMs} ms queued`}</p>}
     {call.usage&&<p>Tokens in / out / thinking · {[call.usage.total_input_tokens,call.usage.total_output_tokens,call.usage.total_reasoning_tokens].map(n=>n??'—').join(' / ')}</p>}
     {call.runtimeTurnMs!=null&&<p>TrueForge turn duration {(call.runtimeTurnMs/1000).toFixed(1)} s</p>}
     {call.cancelTrigger&&<p>Cancel request {call.cancelRequest} · {call.cancelTrigger}</p>}
     {call.runtimeCancellationReason&&<p>Runtime cancellation · {cancellationExplanation[call.runtimeCancellationReason]||'Reason withheld'}</p>}
     {call.sessionId&&<p>Session <code>{call.sessionId}</code>{call.turnId&&<> · Turn <code>{call.turnId}</code></>}</p>}
    </div>
   </div>)}
  </details>}
  <div className="flow" ref={canvas} aria-label="Agent execution graph">
   <AgentStages.Provider value={incident.nodes}><ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodeClick={(_e,n)=>setSelected(Number(n.id))} minZoom={.4} maxZoom={1.8} nodesConnectable={false}>
    <Background gap={20} size={1.6} color="var(--flow-dot)"/>
    <Controls position="top-right" showInteractive={false} fitViewOptions={fitOptions}/>
    <InitialFit container={canvas}/>
   </ReactFlow></AgentStages.Provider>
  </div>
  <div className="stage-strip" role="group" aria-label="Select workflow stage">
   {incident.nodes.map(n=>{
    const status=approvalWaiting(n)?'awaiting_approval':n.status
    return <button key={n.id} type="button" onClick={()=>setSelected(n.id)} aria-pressed={selected===n.id}>
     <span className={'stage-dot '+status} aria-hidden="true"/><span>{n.title}</span><span className="stage-status">{format(status)}</span>
    </button>
   })}
  </div>
 </Panel>
 <Panel title="Context engineering"><div className="panel-body workflow-details">
  {!incident.investigation?.modelCalls?.some(call=>call.contextInspection)&&<p>Local workflow. No model context assembled for this incident.</p>}
  {incident.investigation?.modelCalls?.filter(call=>call.contextInspection).map(call=>{
   const context=call.contextInspection!
   return <details className="memory-record" key={call.stage}><summary><span><strong>{format(call.stage)}</strong><small>{context.estimatedTokens} estimated data tokens · {context.bytes} bytes</small></span></summary>
    <p>Prepared in {context.preparationMs.toFixed(1)} ms · data budget {context.budget} estimated tokens</p>
    <p>Included · {context.included.map(item=>item.id+' ('+format(item.source)+')').join(', ')||'None'}</p>
    <p>Excluded · {context.excluded.map(item=>item.id).join(', ')||'None'}</p>
    <p>Historical references · {context.memoryIds.join(', ')||'None'}</p>
    {call.usage?.total_input_tokens!=null&&<p>Runtime input usage · {call.usage.total_input_tokens} tokens</p>}
    {call.nativeCompaction?.length?<p>TrueForge compaction verified · {call.nativeCompaction.map(event=>event.eventId).join(', ')}</p>:<p>Local assembly recorded. No native compaction event observed.</p>}
    {call.status!=='completed'&&<p>Model stage · {format(call.status)}</p>}
   </details>
  })}
 </div></Panel>
 <MemoryEvidence incident={incident}/>
 <Panel title="TrueForge delegation" action={<span className="micro-label">Orchestrator · main</span>}>
  <div className="panel-body">
   <p>{delegationStatus}</p>
   {delegation?.map(child=><div className="record delegation-record" key={child.threadId}><div><strong>{child.name}</strong><p>{child.task}</p>{child.finding&&<><p>{child.finding.summary}</p><p>Evidence <code>{child.finding.references.join(', ')}</code></p></>}{child.failure&&<p>{format(child.failure)}</p>}<details><summary>Runtime identifiers</summary><p>Parent <code>{child.parentThreadId}</code> · Child <code>{child.threadId}</code></p><p>Tool call <code>{child.toolCallId}</code> · Turn <code>{child.turnId}</code></p></details></div><div className="delegation-state"><Badge value={child.status}/>{child.durationMs!=null&&<small>{(child.durationMs/1000).toFixed(1)} s</small>}</div></div>)}
   {incident.investigation?.delegationFallback&&<p>Local fallback · {format(incident.investigation.delegationFallback)}</p>}
  </div>
 </Panel><div className="dual"><Panel title="Agent inspection" action={<CodeXml size={18} className="muted"/>}>
  <div className="panel-body workflow-details"><label className="field">Stage<select aria-label="Stage" value={selected} onChange={e=>setSelected(Number(e.target.value))}>{incident.nodes.map(n=><option key={n.id} value={n.id}>{n.title}</option>)}</select></label><div className="inline"><Badge value={node.status}/><span className="muted">{node.agent} · {node.tools.length} tool calls {node.duration!=null&&` · ${node.duration} ms`}</span></div>
  {node.source&&<p className="muted">{node.source} · {node.model}</p>}
  {(incident.investigation?.decisions.length??0)>0&&<details><summary>TrueForge decisions</summary>{incident.investigation?.decisions.map(item=><div key={item.turnId}><strong>{item.stage} · {item.model}</strong><pre>{JSON.stringify(item.output,null,2)}</pre></div>)}</details>}
  <p>{node.output?.summary||node.error||'Execution details appear as the workflow runs.'}</p><details><summary>Context input</summary><pre>{JSON.stringify(node.input??{},null,2)}</pre></details><details><summary>Structured output and evidence</summary><pre>{JSON.stringify(node.output??{},null,2)}</pre></details><details><summary>Tool calls, errors and retries</summary><pre>{JSON.stringify(node.tools,null,2)}</pre></details></div>
 </Panel><Panel title="Live event stream" action={<GitBranch size={17} className="muted"/>}><Timeline events={incident.timeline}/></Panel></div><Panel title="Agent performance"><div className="panel-body">{[...new Set(incident.nodes.filter(n=>n.agent!=='Human operator').map(n=>n.agent))].map(agent=>{const assigned=incident.nodes.filter(n=>n.agent===agent);const completed=assigned.filter(n=>n.status==='completed');return <div className="record" key={agent}><strong>{agent}</strong><small>{completed.length}/{assigned.length} stages · {assigned.reduce((sum,n)=>sum+n.tools.length,0)} calls · {assigned.reduce((sum,n)=>sum+(n.duration||0),0).toLocaleString()} ms</small></div>})}</div></Panel></>
}
