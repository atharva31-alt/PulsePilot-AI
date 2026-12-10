import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {dashboardAuthentication} from '../server/dashboard-auth.js';

test('dashboard authentication requires both settings and preserves the opt-out',()=>{
 assert.equal(dashboardAuthentication({}),null);
 assert.throws(()=>dashboardAuthentication({PULSE_DASHBOARD_USER:'operator'}),/Set both/);
});

test('dashboard credentials work only through an HTTPS proxy',()=>{
 const password='fixture-only';
 const middleware=dashboardAuthentication({
  PULSE_DASHBOARD_USER:'operator',
  PULSE_DASHBOARD_PASSWORD_SHA256:createHash('sha256').update(password).digest('hex')
 });
 function invoke(proto,credentials){
  const values={'X-Forwarded-Proto':proto,Authorization:credentials&&'Basic '+Buffer.from(credentials).toString('base64')};
  let status,proceeded=false;
  const headers={};
  const res={
   set(name,value){if(typeof name==='string')headers[name]=value;else Object.assign(headers,name);return this;},
   sendStatus(value){status=value;}
  };
  middleware({get:name=>values[name]},res,()=>{proceeded=true;});
  return {status,proceeded,headers};
 }
 const missing=invoke('https');
 assert.equal(missing.status,401);
 assert.match(missing.headers['WWW-Authenticate'],/^Basic /);
 assert.equal(invoke('https','operator:wrong').status,401);
 assert.equal(invoke('http','operator:'+password).status,403);
 assert.equal(invoke('https','operator:'+password).proceeded,true);
});
