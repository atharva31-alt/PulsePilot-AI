import {test} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEngine} from '../server/engine.js';
import {execute} from '../server/tools.js';

function setup(t,path=':memory:'){
 const engine=createEngine(path,5);
 t.after(()=>engine.close());
 return engine;
}
function wait(engine,incident,status){
 return new Promise((resolve,reject)=>{
  let timer;
  const check=()=>{
   if(incident.status!==status)return;
   clearTimeout(timer);
   engine.events.off('change',check);
   resolve(incident);
  };
  timer=setTimeout(()=>{engine.events.off('change',check);reject(Error(`Expected ${status}, received ${incident.status}`));},3000);
  engine.events.on('change',check);check();
 });
}
test('flagship gathers evidence, awaits approval, verifies recovery, generates report and learns',async t=>{
 const engine=setup(t);
 const i=engine.create();
 assert.equal(i.current.p95,2400);
 assert.equal(engine.snapshot().services.find(s=>s.name===i.service).status,'Critical');
 assert.throws(()=>engine.create(),/already has/);
 assert.throws(()=>execute(i,{tools:[]},'apply_remediation',{proposalId:'unknown'}),/Approved/);
 await wait(engine,i,'awaiting_approval');
 assert.equal(i.nodes[2].tools[0].name,'search_logs');
 assert.equal(i.nodes[3].tools[0].name,'get_metrics');
 assert.ok(Math.abs(i.nodes[2].start-i.nodes[3].start)<10);
 assert.equal(i.root.confidence,97);
 assert.deepEqual(i.root.references,['CFG-01','MET-01','LOG-02','LOG-03']);
 assert.equal(i.root.memory[0].score,100);
 assert.ok(i.sandbox[0].tests.every(t=>t.passed));
 assert.throws(()=>engine.decide(i.id,{action:'approve',proposalId:'stale'}),/pending/);
 engine.decide(i.id,{action:'approve',proposalId:i.proposal.id});
 assert.throws(()=>engine.decide(i.id,{action:'approve',proposalId:i.proposal.id}),/pending/);
 await wait(engine,i,'resolved');
 assert.equal(i.current.p95,180);
 assert.equal(i.current.error,.3);
 assert.equal(i.report.executed,true);
 assert.equal(i.report.recovery.passed,true);
 assert.equal(i.report.audit[0].action,'approve');
 assert.equal(engine.snapshot().memory[0].successfulFix,i.proposal.summary);
 assert.throws(()=>execute(i,{tools:[]},'apply_remediation',{proposalId:i.proposal.id}),/cannot execute/);
});
test('rejecting preserves impact and persists the decision',async t=>{
 const directory=mkdtempSync(join(tmpdir(),'pulse-test-'));
 const path=join(directory,'test.sqlite');
 const engine=createEngine(path,1);
 let reopened;
 t.after(()=>{engine.close();reopened?.close();rmSync(directory,{recursive:true,force:true});});
 const i=engine.create();
 await wait(engine,i,'awaiting_approval');
 engine.decide(i.id,{action:'reject',proposalId:i.proposal.id,note:'Wait for service owner'});
 reopened=createEngine(path,1);
 assert.equal(reopened.get(i.id).audit[0].note,'Wait for service owner');
 assert.equal(reopened.get(i.id).current.p95,2400);
 assert.equal(reopened.get(i.id).applied,undefined);
 assert.equal(reopened.snapshot().memory[0].outcome,'rejected');
});
test('older terminal SQLite records get reconciled without changing their stored evidence',async t=>{
 const directory=mkdtempSync(join(tmpdir(),'pulse-history-'));
 const path=join(directory,'test.sqlite');
 t.after(()=>rmSync(directory,{recursive:true,force:true}));
 let engine=createEngine(path,1);
 let id;
 try{
  const incident=engine.create();
  id=incident.id;
  await wait(engine,incident,'awaiting_approval');
  engine.decide(id,{action:'reject',proposalId:incident.proposal.id});
 }finally{engine.close();}
 const db=new DatabaseSync(path);
 const stored=JSON.parse(db.prepare('SELECT data FROM incidents WHERE id=?').get(id).data);
 stored.nodes[9].status='completed';
 stored.nodes.slice(10).forEach(node=>{node.status='queued';});
 delete stored.report.stages;
 db.prepare('UPDATE incidents SET data=? WHERE id=?').run(JSON.stringify(stored),id);
 db.close();
 engine=createEngine(path,1);
 try{
  const incident=engine.get(id);
  assert.deepEqual(incident.nodes.slice(9).map(node=>node.status),['rejected','blocked','blocked','completed']);
  assert.deepEqual(incident.evidence,stored.evidence);
  assert.deepEqual(incident.audit,stored.audit);
  assert.equal(incident.report.stages[12].status,'completed');
 }finally{engine.close();}
});
test('approval expiration prevents a late decision',async t=>{
 const engine=setup(t);
 const i=engine.create({timeout:1});
 await wait(engine,i,'timed_out');
 assert.throws(()=>engine.decide(i.id,{action:'approve',proposalId:i.proposal.id}),/pending/);
 assert.equal(i.audit[0].action,'timeout');
 assert.equal(i.applied,undefined);
});
test('modification records feedback and submits a new tested proposal',async t=>{
 const engine=setup(t);
 const i=engine.create({scenario:'cache'});
 await wait(engine,i,'awaiting_approval');
 const old=i.proposal.id;
 engine.decide(i.id,{action:'modify',proposalId:old,note:'Stage the change'});
 await wait(engine,i,'awaiting_approval');
 assert.notEqual(i.proposal.id,old);
 assert.equal(i.nodes[7].input.feedback,'Stage the change');
 assert.equal(i.sandbox.length,2);
 assert.equal(i.applied,undefined);
});
test('three sandbox failures result in escalation without approval',async t=>{
 const engine=setup(t);
 const i=engine.create({failure:'sandbox'});
 await wait(engine,i,'escalated');
 assert.equal(i.sandbox.length,3);
 assert.ok(i.sandbox.every(run=>!run.passed));
 assert.deepEqual(i.nodes.slice(8).map(node=>node.status),['failed','blocked','blocked','blocked','completed']);
 assert.deepEqual(i.report.stages.map(stage=>stage.status),i.nodes.map(node=>node.status));
});
test('candidate fallback progresses only after passing',async t=>{
 const engine=setup(t);
 const i=engine.create({failure:'candidate'});
 await wait(engine,i,'awaiting_approval');
 assert.deepEqual(i.sandbox.map(r=>r.passed),[false,true]);
});
test('log failure narrows twice, reads partial evidence and reduces confidence',async t=>{
 const engine=setup(t);
 const i=engine.create({failure:'tool'});
 await wait(engine,i,'awaiting_approval');
 assert.deepEqual(i.nodes[2].tools.map(c=>c.status),['error','error','error','ok']);
 assert.equal(i.nodes[2].tools.at(-1).name,'read_log_file');
 assert.equal(i.root.confidence,83);
 assert.throws(()=>execute(i,{tools:[]},'search_logs',{query:9}),/expected string/i);
});
test('failed recovery restores synthetic snapshot and escalates',async t=>{
 const engine=setup(t);
 const i=engine.create({failure:'remediation'});
 await wait(engine,i,'awaiting_approval');
 engine.decide(i.id,{action:'approve',proposalId:i.proposal.id});
 await wait(engine,i,'escalated');
 assert.deepEqual(i.nodes[11].tools.map(c=>c.name),['verify_recovery','rollback_remediation','verify_recovery']);
 assert.equal(i.rolledBack,true);
 assert.equal(i.recovery.rollback.intact,true);
 assert.equal(i.recovery.first.passed,false);
 assert.deepEqual(i.nodes.slice(10).map(node=>node.status),['rolled_back','failed','completed']);
 assert.deepEqual(i.report.before,i.report.after);
 assert.equal(i.report.executed,true);
 assert.equal(i.liveConfiguration,i.evidence.configuration.current);
 assert.equal(i.current.p95,2400);
});
test('all scenario signatures match their synthetic evidence',async t=>{
 const engine=setup(t);
 for(const scenario of ['database','memory','payment','cache']){
  const i=engine.create({scenario,speed:.05});
  await wait(engine,i,'awaiting_approval');
  assert.equal(i.root.summary,i.scenario.cause);
  assert.equal(i.root.confidence,97);
 }
 assert.equal(engine.snapshot().incidents.length,4);
 engine.reset();
 assert.equal(engine.snapshot().incidents.length,0);
 assert.ok(engine.snapshot().memory.every(m=>m.seeded));
});
test('optional narration is isolated and a model failure falls back safely',async t=>{
 const received=[];
 const engine=createEngine(':memory:',1,async input=>{
  received.push(input);
  if(received.length===1)return 'The synthetic configuration changed before alerting.';
  throw Error('Model unavailable');
 });
 t.after(()=>engine.close());
 const first=engine.create();
 await wait(engine,first,'awaiting_approval');
 assert.equal(first.root.modelStatus,'Local Ollama note');
 assert.match(first.root.modelNote,/synthetic/);
 assert.equal(first.applied,undefined);
 const second=engine.create({scenario:'memory'});
 await wait(engine,second,'awaiting_approval');
 assert.match(second.root.modelStatus,/fallback/);
 assert.equal(second.root.confidence,97);
 assert.deepEqual(Object.keys(received[0]),['root','metrics']);
});
