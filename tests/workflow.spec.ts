import {expect,test,type Page} from '@playwright/test'

async function visibleNodes(page:Page,fullyFitted=false){
 return page.locator('.react-flow__node').evaluateAll((nodes,fullyFitted)=>{
  const canvas=document.querySelector('.flow')!.getBoundingClientRect()
  return nodes.filter(node=>{
   const box=node.getBoundingClientRect()
   const style=getComputedStyle(node)
   if(fullyFitted&&(box.left<canvas.left||box.right>canvas.right||box.top<canvas.top||box.bottom>canvas.bottom))return false
   return box.width>30&&box.height>25&&style.visibility==='visible'&&Number(style.opacity)>0&&
    Math.min(box.right,canvas.right)-Math.max(box.left,canvas.left)>25&&
    Math.min(box.bottom,canvas.bottom,innerHeight)-Math.max(box.top,canvas.top,0)>20
  }).length
 },fullyFitted)
}

test('workflow preserves the viewport across SSE and fits a newly selected incident',async({page,request},info)=>{
 test.skip(info.project.name==='mobile','Mobile uses the stage list instead of the canvas')
 const {token}=await (await request.get('/api/state')).json()
 const headers={'X-Pulse-Token':token}
 expect((await request.post('/api/reset',{headers,data:{}})).ok()).toBe(true)
 async function launch(scenario:string,failure='none',timeout=180){
  const res=await request.post('/api/incidents',{headers,data:{scenario,speed:.85,failure,timeout,approvalMode:'local'}})
  expect(res.ok()).toBe(true)
  return (await res.json()).id as string
 }
 const checkout=await launch('checkout')
 await page.goto('/#live-agent-workflow?id='+checkout)
 const canvas=page.locator('.flow')
 await canvas.scrollIntoViewIfNeeded()
 await expect.poll(()=>visibleNodes(page,true)).toBe(13)
 const viewport=page.locator('.react-flow__viewport')
 await page.locator('.react-flow__controls-zoomin').click()
 const box=(await canvas.boundingBox())!
 await page.mouse.move(box.x+10,box.y+18)
 await page.mouse.down()
 await page.mouse.move(box.x+26,box.y+31,{steps:4})
 await page.mouse.up()
 const transform=await viewport.evaluate(el=>getComputedStyle(el).transform)
 const events=page.getByRole('heading',{name:'Live event stream'}).locator('xpath=../..').locator('.event')
 const startCount=await events.count()
 await expect.poll(()=>events.count()).toBeGreaterThan(startCount)
 await page.getByRole('button',{name:'Review approval'}).waitFor({state:'attached'})
 // Force a canvas layout resize while the stream is still active.
 const previousWidth=(await canvas.boundingBox())!.width
 await page.setViewportSize({width:1366,height:1000})
 await expect.poll(async()=>(await canvas.boundingBox())!.width).not.toBe(previousWidth)
 await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))))
 await expect.poll(()=>visibleNodes(page)).toBeGreaterThan(7)
 expect(await viewport.evaluate(el=>getComputedStyle(el).transform)).toBe(transform)
 const state=await (await request.get('/api/state')).json()
 const proposalId=state.incidents.find((item:{id:string})=>item.id===checkout).proposal.id
 const rejection=await request.post('/api/incidents/'+checkout+'/approval',{headers,data:{action:'reject',proposalId}})
 expect(rejection.ok()).toBe(true)
 await expect(page.getByRole('group',{name:'Select workflow stage'}).getByRole('button',{name:'Human approval Rejected'})).toBeVisible()
 expect(await viewport.evaluate(el=>getComputedStyle(el).transform)).toBe(transform)
 const next=await launch('cache','sandbox')
 await page.getByRole('combobox',{name:'Select incident'}).selectOption(next)
 await canvas.scrollIntoViewIfNeeded()
 await expect.poll(()=>visibleNodes(page,true)).toBe(13)
 await expect(page.getByRole('group',{name:'Select workflow stage'}).getByRole('button',{name:'Sandbox testing Failed'})).toBeVisible({timeout:12000})
 await expect(page.getByRole('button',{name:'View report'})).toBeVisible()
 await expect.poll(()=>visibleNodes(page,true)).toBe(13)
})
test('advanced simulation options are keyboard accessible and produce a terminal timeout',async({page,request})=>{
 const {token}=await (await request.get('/api/state')).json()
 expect((await request.post('/api/reset',{headers:{'X-Pulse-Token':token},data:{}})).ok()).toBe(true)
 await page.goto('/')
 await page.getByRole('button',{name:'Simulate Incident'}).click()
 const dialog=page.getByRole('dialog')
 const advanced=dialog.getByText('Advanced simulation settings')
 const timeout=dialog.getByRole('spinbutton',{name:'Approval timeout (seconds)'})
 await expect(timeout).toBeHidden()
 await advanced.focus()
 await page.keyboard.press('Enter')
 await timeout.fill('1')
 await dialog.getByLabel('Failure injection').selectOption('tool')
 await expect(dialog.getByText('The log index fails.',{exact:false})).toBeVisible()
 await page.keyboard.press('Escape')
 await expect(dialog).toHaveCount(0)
 await expect(page.getByRole('button',{name:'Simulate Incident'})).toBeFocused()
 await page.getByRole('button',{name:'Simulate Incident'}).click()
 await dialog.getByRole('button',{name:'Start simulation'}).click()
 const stages=page.getByRole('group',{name:'Select workflow stage'})
 await expect(stages.getByRole('button',{name:'Human approval Timed out'})).toBeVisible({timeout:18000})
 await expect(stages.getByRole('button',{name:'Remediation Blocked'})).toBeVisible()
 await expect(stages.getByRole('button',{name:'Report and memory update Completed'})).toBeVisible()
 const {incidents}=await (await request.get('/api/state')).json()
 expect(incidents[0].nodes[2].tools.map((tool:{name:string})=>tool.name)).toContain('read_log_file')
 expect(incidents[0].nodes[2].tools[0].status).toBe('error')
 if(await page.locator('.flow').isVisible()){
  await page.locator('.flow').scrollIntoViewIfNeeded()
  await expect.poll(()=>visibleNodes(page,true)).toBe(13)
 }
})
