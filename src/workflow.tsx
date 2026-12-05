import {useState} from 'react'
import {Background,Controls,Handle,Position,ReactFlow,type NodeProps,type Node} from '@xyflow/react'
import {Bot,CodeXml,GitBranch} from 'lucide-react'
import '@xyflow/react/dist/style.css'
import {Badge,Empty,Panel,Timeline} from './ui'
import {approvalLabel,format,investigationMode,type AgentNode,type Incident} from './model'

const positions=[[0,66],[232,66],[464,0],[464,132],[696,66],[928,66],[928,286],[696,286],[464,286],[232,286],[0,286],[0,450],[232,450]]
const pairs=[[0,1],[1,2],[1,3],[2,4],[3,4],[4,5],[5,6],[6,7],[7,8],[8,9],[9,10],[10,11],[11,12]]
function AgentCard({data}:NodeProps<Node<AgentNode>>){
 const reverse=data.id>=6&&data.id<=10
 const input=data.id===6||data.id===11?Position.Top:reverse?Position.Right:Position.Left
 const output=data.id===5||data.id===10?Position.Bottom:reverse?Position.Left:Position.Right
 return <div className={'flow-node '+data.status}><Handle type="target" position={input}/><small><Bot size={14}/>{data.agent}</small><strong>{data.title}</strong><div><Badge value={data.status}/><span>{data.duration!=null?`${(data.duration/1000).toFixed(2)} s`:''}</span></div><Handle type="source" position={output}/></div>
}
const nodeTypes={agent:AgentCard}
export function Workflow({incident}:{incident?:Incident}){
 const [selected,setSelected]=useState(0)
 if(!incident)return <Panel title="Workflow canvas"><Empty title="No active workflow">Simulate an incident to inspect its agent execution.</Empty></Panel>
 const nodes=incident.nodes.map(n=>({id:String(n.id),type:'agent',position:{x:positions[n.id][0],y:positions[n.id][1]},data:n,draggable:false,ariaLabel:n.title}))
 const edges=pairs.map(([source,target])=>({id:`${source}-${target}`,source:String(source),target:String(target),type:'smoothstep',animated:incident.nodes[target].status==='running',style:{stroke:incident.nodes[source].status==='completed'?'var(--flow-complete)':'var(--flow-edge)',strokeWidth:2}}))
 const node=incident.nodes[selected]
 const delegation=incident.investigation?.delegations
 const delegationFallback=incident.investigation?.delegationFallback
 const delegationStatus=delegationFallback?'Local fallback':delegation?.length?format(delegation.at(-1)!.status):incident.status==='investigating'?'Not yet observed':'Skipped · no native child recorded'
 return <><Panel title={incident.title} action={<Badge value={incident.status}/>}>
  <div className="annotation" role="status"><strong>{investigationMode(incident.investigation)}</strong>{incident.investigation?.model&&<code>{incident.investigation.model}</code>}{incident.investigation?.fallbackReason&&<span>{incident.investigation.fallbackReason.replaceAll('_',' ')}</span>}</div>
  <div className="annotation"><strong>{approvalLabel(incident.approvalMode)}</strong>{incident.nativeApproval&&<span>{format(incident.nativeApproval.status)}{incident.nativeApproval.model&&` · ${incident.nativeApproval.model}`}{incident.nativeApproval.decisionSchedulerWaitMs!=null&&` · ${incident.nativeApproval.decisionSchedulerWaitMs} ms decision queue`}</span>}{incident.nativeApproval?.approvalId&&<code>{incident.nativeApproval.approvalId}</code>}</div>
  {!!incident.investigation?.modelCalls?.length&&<details className="panel-body" open={incident.investigation.modelCalls.some(call=>['timeout','time_budget','cancelled'].includes(call.status))}>
   <summary>TrueForge timing and cancellation</summary>
   {incident.investigation.modelCalls.map(call=><div className="record" key={call.stage}>
    <div><strong>{format(call.stage)} · {format(call.status)}</strong>
     <p>{call.phase&&<>{call.phase} · </>}{call.elapsedMs!=null&&<>{(call.elapsedMs/1000).toFixed(1)} s elapsed · </>}{(call.timeoutMs/1000).toFixed(1)} s timeout · {((call.remainingMs??call.budgetAtStartMs)/1000).toFixed(1)} s active budget {call.remainingMs==null?'at start':'remaining'}</p>
     {call.turnElapsedMs!=null&&<p>Turn observed for {(call.turnElapsedMs/1000).toFixed(1)} s{call.thinkingLevel&&` · Gemini thinking: ${call.thinkingLevel}`}{call.thinkingBudget!=null&&` · Gemini thinking budget: ${call.thinkingBudget} tokens`}</p>}
     {call.promptBytes!=null&&<p>{call.promptBytes} prompt bytes · {call.responseFormat}{call.sessionCreationMs!=null&&` · session setup ${call.sessionCreationMs} ms`}</p>}
     {call.attempts?.map((attempt,index)=><p key={index}>{attempt.model} · {format(attempt.state)} · {attempt.elapsedMs} ms{attempt.schedulerWaitMs!=null&&` · ${attempt.schedulerWaitMs} ms queued`}{attempt.observedIterations&&` · ${attempt.observedIterations} observed model messages`}</p>)}
     {call.fallbackReason&&<p>Fallback · {format(call.fallbackReason)}</p>}
     {call.usage&&<p>Tokens in / out / thinking · {[call.usage.total_input_tokens,call.usage.total_output_tokens,call.usage.total_reasoning_tokens].map(n=>n??'—').join(' / ')}</p>}
     {call.runtimeTurnMs!=null&&<p>TrueForge turn duration {(call.runtimeTurnMs/1000).toFixed(1)} s</p>}
     {call.cancelTrigger&&<p>Cancel request {call.cancelRequest} · {call.cancelTrigger}</p>}
     {call.runtimeCancellationReason&&<p>TrueForge reported: {call.runtimeCancellationReason}</p>}
     {call.sessionId&&<p>Session <code>{call.sessionId}</code>{call.turnId&&<> · Turn <code>{call.turnId}</code></>}</p>}
    </div>
   </div>)}
  </details>}
  <div className="flow" aria-label="Agent execution graph"><ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodeClick={(_e,n)=>setSelected(Number(n.id))} fitView fitViewOptions={{maxZoom:1,padding:.14}} minZoom={.15} maxZoom={1.5} nodesConnectable={false}><Background gap={19}/><Controls showInteractive={false}/></ReactFlow></div><div className="stage-strip" aria-label="Select workflow stage">{incident.nodes.map(n=><button key={n.id} type="button" onClick={()=>setSelected(n.id)} aria-pressed={selected===n.id} title={n.title}><span className={'stage-dot '+n.status}/>{n.title}<span className="stage-status">{format(n.status)}</span></button>)}</div>
 </Panel>
 <Panel title="TrueForge delegation" action={<span className="micro-label">Orchestrator · main</span>}>
  <div className="panel-body">
   <p>{delegationStatus}</p>
   {delegation?.map(child=><div className="record delegation-record" key={child.threadId}><div><strong>{child.name}</strong><p>{child.task}</p>{child.finding&&<><p>{child.finding.summary}</p><p>Evidence <code>{child.finding.references.join(', ')}</code></p></>}{child.failure&&<p>{format(child.failure)}</p>}<details><summary>Runtime identifiers</summary><p>Parent <code>{child.parentThreadId}</code> · Child <code>{child.threadId}</code></p><p>Tool call <code>{child.toolCallId}</code> · Turn <code>{child.turnId}</code></p></details></div><div className="delegation-state"><Badge value={child.status}/>{child.durationMs!=null&&<small>{(child.durationMs/1000).toFixed(1)} s</small>}</div></div>)}
   {incident.investigation?.delegationFallback&&<p>Local fallback · {format(incident.investigation.delegationFallback)}</p>}
  </div>
 </Panel><div className="dual"><Panel title="Agent inspection" action={<CodeXml size={18} className="muted"/>}>
  <div className="panel-body workflow-details"><label className="field">Stage<select value={selected} onChange={e=>setSelected(Number(e.target.value))}>{incident.nodes.map(n=><option key={n.id} value={n.id}>{n.title}</option>)}</select></label><div className="inline"><Badge value={node.status}/><span className="muted">{node.agent} · {node.tools.length} tool calls {node.duration!=null&&` · ${node.duration} ms`}</span></div>
  {node.source&&<p className="muted">{node.source} · {node.model}</p>}
  {(incident.investigation?.decisions.length??0)>0&&<details><summary>TrueForge decisions</summary>{incident.investigation?.decisions.map(item=><div key={item.turnId}><strong>{item.stage} · {item.model}</strong><pre>{JSON.stringify(item.output,null,2)}</pre></div>)}</details>}
  <p>{node.output?.summary||node.error||'Execution details appear as the workflow runs.'}</p><details><summary>Context input</summary><pre>{JSON.stringify(node.input??{},null,2)}</pre></details><details><summary>Structured output and evidence</summary><pre>{JSON.stringify(node.output??{},null,2)}</pre></details><details><summary>Tool calls, errors and retries</summary><pre>{JSON.stringify(node.tools,null,2)}</pre></details></div>
 </Panel><Panel title="Live event stream" action={<GitBranch size={17} className="muted"/>}><Timeline events={incident.timeline}/></Panel></div><Panel title="Agent performance"><div className="panel-body">{[...new Set(incident.nodes.filter(n=>n.agent!=='Human operator').map(n=>n.agent))].map(agent=>{const assigned=incident.nodes.filter(n=>n.agent===agent);const completed=assigned.filter(n=>n.status==='completed');return <div className="record" key={agent}><strong>{agent}</strong><small>{completed.length}/{assigned.length} stages · {assigned.reduce((sum,n)=>sum+n.tools.length,0)} calls · {assigned.reduce((sum,n)=>sum+(n.duration||0),0).toLocaleString()} ms</small></div>})}</div></Panel></>
}
