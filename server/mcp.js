import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {z} from 'zod';
import {execute,registry} from './tools.js';

const server=new McpServer({name:'pulsepilot-ai',version:'1.0.0'});
const port=z.coerce.number().int().min(1).max(65535).parse(process.env.PORT||5173);
const descriptions={
 get_alert:'Read the synthetic service alert and severity.',
 search_logs:'Search synthetic application logs by text, level and time.',
 get_metrics:'Read baseline and incident synthetic metrics.',
 inspect_config:'Compare current and previous synthetic configuration values.',
 read_log_file:'Read the synthetic fallback log buffer.',
 verify_recovery:'Check current synthetic recovery thresholds.'
};
for(const [name,description] of Object.entries(descriptions)){
 const [input]=registry[name];
 server.registerTool(name,{
  description,
  inputSchema:input.extend({incidentId:z.string().regex(/^INC-[0-9A-F]{6}$/)}),
  outputSchema:z.object({result:z.unknown()}),
  annotations:{readOnlyHint:true,openWorldHint:false}
 },async({incidentId,...args})=>{
  try{
   const response=await fetch(`http://127.0.0.1:${port}/api/state`,{signal:AbortSignal.timeout(3000)});
   if(!response.ok)throw Error('Simulation server unavailable');
   const {incidents}=await response.json();
   const incident=incidents.find(i=>i.id===incidentId);
   if(!incident)throw Error('Synthetic incident not found');
   const call={tools:[]};
   try{
    const result=execute(incident,call,name,args);
    return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:{result}};
   }finally{
    const {status,duration}=call.tools[0];
    console.error(JSON.stringify({source:'mcp',incidentId,tool:name,status,duration}));
   }
  }catch(error){return {isError:true,content:[{type:'text',text:error.message}]};}
 });
}
await server.connect(new StdioServerTransport());
