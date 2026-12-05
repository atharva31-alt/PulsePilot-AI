import {test,expect} from '@playwright/test'

const widths=[320,360,375,390,414,480,768,1024,1280,1366,1440,1536,1920]
const screens=[
 ['overview','Operations overview'],['incidents','Incidents'],['live-agent-workflow','Live Agent Workflow'],
 ['observability','Observability'],['approval-center','Approval Center'],['sandbox','Sandbox'],
 ['incident-memory','Incident Memory'],['reports','Reports'],['settings','Settings'],
 ['connected-services','Connected Services'],['live-overview','Live Overview'],['monitoring-incidents','Monitoring Incidents']
]

test('all screens fit supported widths and both themes',async({page},info)=>{
 test.skip(info.project.name!=='desktop','This sweep sets every requested viewport explicitly')
 test.setTimeout(180000)
 await page.goto('/')
 for(const theme of ['light','dark']){
  await page.getByRole('button',{name:'Toggle color theme'}).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme',theme)
  for(const [hash,title] of screens){
   await page.evaluate(value=>location.hash=value,hash)
   await expect(page.locator('main h1')).toHaveText(title)
   for(const width of widths){
    await page.setViewportSize({width,height:840})
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),theme+' '+hash+' at '+width).toBe(true)
    const overlap=await page.evaluate(()=>{
     const heading=document.querySelector('main h1')?.getBoundingClientRect()
     const actions=document.querySelector('.header-actions')?.getBoundingClientRect()
     return !!(heading&&actions&&actions.width&&actions.height&&
      heading.left<actions.right&&heading.right>actions.left&&heading.top<actions.bottom&&heading.bottom>actions.top)
    })
    expect(overlap,theme+' '+hash+' action and heading at '+width).toBe(false)
    const cardsOverlap=await page.evaluate(()=>[...document.querySelectorAll('.stat-grid')].some(grid=>{
     const cards=[...grid.children].map(card=>card.getBoundingClientRect())
     return cards.some((a,index)=>cards.slice(index+1).some(b=>
      a.left<b.right-.5&&a.right>b.left+.5&&a.top<b.bottom-.5&&a.bottom>b.top+.5))
    }))
    expect(cardsOverlap,theme+' '+hash+' metric cards at '+width).toBe(false)
   }
   for(const width of [1440,768,390]){
    await page.setViewportSize({width,height:900})
    await page.screenshot({path:info.outputPath(`${theme}-${width}-${hash}.png`),animations:'disabled'})
   }
  }
 }
 await page.evaluate(()=>location.hash='settings')
 await page.setViewportSize({width:1440,height:900})
 await page.getByRole('heading',{name:'Runtime connection'}).waitFor()
 await expect(page.getByText('Disabled',{exact:true})).toBeVisible()
 await page.screenshot({path:info.outputPath('settings-desktop-dark.png'),fullPage:true})
 await page.getByRole('button',{name:'Toggle color theme'}).click()
 await expect(page.locator('html')).toHaveAttribute('data-theme','light')
 await page.screenshot({path:info.outputPath('settings-desktop-light.png'),fullPage:true})
 await page.setViewportSize({width:390,height:840})
 await page.screenshot({path:info.outputPath('settings-mobile-light.png'),fullPage:true})
 await page.getByRole('button',{name:'Open navigation'}).click()
 await expect(page.getByRole('dialog',{name:'Primary'})).toBeVisible()
 expect(await page.evaluate(()=>getComputedStyle(document.body).overflow)).toBe('hidden')
 await page.getByRole('button',{name:'Overview',exact:true}).click()
 await expect(page.getByRole('heading',{name:'Operations overview'})).toBeVisible()
 await page.getByRole('button',{name:'Toggle color theme'}).click()
 await page.screenshot({path:info.outputPath('overview-mobile-dark.png'),fullPage:true})
 await page.getByRole('button',{name:'Simulate Incident',exact:true}).click()
 await expect(page.getByRole('dialog',{name:'Simulate incident'})).toBeVisible()
})

test('memory receipt stays readable on a narrow screen',async({page,request},info)=>{
 test.skip(info.project.name!=='desktop','This check sets a narrow viewport explicitly')
 const response=await request.get('/api/state')
 const snapshot=await response.json()
 const key='PPMEM'+'A'.repeat(24)
 const [record]=snapshot.memory
 record.nativeMemory={status:'verified',key,timestamp:'2026-12-05T12:00:00Z'}
 snapshot.nativeMemoryStatus='verified'
 await page.route('**/api/state',route=>route.fulfill({json:snapshot}))
 await page.route('**/api/events',route=>route.abort())
 await page.setViewportSize({width:320,height:840})
 await page.goto('/#incident-memory')
 await page.getByRole('textbox',{name:'Search memory'}).fill(record.id)
 await page.locator('.memory-record > summary').click()
 await expect(page.getByText(key,{exact:true})).toBeVisible()
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320)
})
