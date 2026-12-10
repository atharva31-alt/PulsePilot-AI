import {spawn,type ChildProcess} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {expect,test} from '@playwright/test'

let app:ChildProcess
let base:string
const proxyHeaders={'X-Forwarded-Proto':'https'}

test.beforeAll(async()=>{
 const probe=createServer().listen(0,'127.0.0.1')
 await once(probe,'listening')
 const address=probe.address()
 if(!address||typeof address==='string')throw Error('Could not bind preview port')
 const {port}=address
 await new Promise<void>(resolve=>probe.close(()=>resolve()))
 base='http://127.0.0.1:'+port
 app=spawn(process.execPath,['server/index.js'],{env:{...process.env,PORT:String(port),HOST:'127.0.0.1',PULSE_DB:':memory:',
  PULSE_CLOUD:'true',PULSE_PUBLIC_DEMO:'true',PULSE_PUBLIC_ORIGIN:'https://demo.example.com',
  TRUEFORGE_ENABLED:'false',TRUEFORGE_INVESTIGATION:'false',TRUEFORGE_NATIVE_APPROVAL:'false'
 },stdio:'ignore'})
 await expect.poll(async()=>fetch(base+'/healthz').then(response=>response.status).catch(()=>0)).toBe(200)
})

test.afterAll(async()=>{
 if(app?.exitCode===null){
  const closed=once(app,'close')
  app.kill()
  await closed
 }
})

test('anonymous dashboard opens and browser contexts receive different secure session cookies',async({page,browser})=>{
 await page.setExtraHTTPHeaders(proxyHeaders)
 const response=await page.goto(base)
 expect(response?.status()).toBe(200)
 await expect(page.getByText('PUBLIC DEMO',{exact:false})).toBeVisible()
 await expect(page.locator('.page-kicker')).toHaveText(/^CONNECTED /)
 const first=(await page.context().cookies(base)).find(cookie=>cookie.name==='__Host-pulse_demo')
 expect(first).toMatchObject({httpOnly:true,secure:true,sameSite:'Strict'})
 const other=await browser.newContext({extraHTTPHeaders:proxyHeaders})
 try{
  const secondPage=await other.newPage()
  await secondPage.goto(base)
  await expect(secondPage.getByText('PUBLIC DEMO',{exact:false})).toBeVisible()
  const second=(await other.cookies(base)).find(cookie=>cookie.name==='__Host-pulse_demo')
  expect(second?.value).toBeTruthy()
  expect(second?.value).not.toBe(first?.value)
 }finally{await other.close()}
})
