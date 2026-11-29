import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {createEngine} from '../server/engine.js';

test('MCP stdio client lists and calls the read-only synthetic tools',async t=>{
 const engine=createEngine(':memory:',5);
 const incident=engine.create();
 const http=createServer((_req,res)=>res.end(JSON.stringify(engine.snapshot())));
 await new Promise(resolve=>http.listen(0,'127.0.0.1',resolve));
 const client=new Client({name:'pulsepilot-tests',version:'1.0.0'});
 const transport=new StdioClientTransport({command:process.execPath,args:['server/mcp.js'],env:{...process.env,PORT:String(http.address().port)},stderr:'pipe'});
 t.after(async()=>{await client.close();await new Promise(resolve=>http.close(resolve));engine.close();});
 await client.connect(transport);
 const {tools}=await client.listTools();
 assert.equal(tools.length,6);
 assert.ok(tools.every(tool=>tool.annotations.readOnlyHint));
 const result=await client.callTool({name:'get_metrics',arguments:{incidentId:incident.id}});
 assert.equal(result.structuredContent.result.incident.p95,2400);
 const missing=await client.callTool({name:'get_metrics',arguments:{incidentId:'INC-000000'}});
 assert.equal(missing.isError,true);
});
