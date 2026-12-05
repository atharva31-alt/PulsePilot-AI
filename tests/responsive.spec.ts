import {test,expect} from '@playwright/test'

const widths=[320,360,375,390,414,430,768,1024,1280,1366,1440,1920,2560]
const screens=[
 ['overview','Operations overview'],['incidents','Incidents'],['live-agent-workflow','Live Agent Workflow'],
 ['observability','Observability'],['approval-center','Approval Center'],['sandbox','Sandbox'],
 ['incident-memory','Incident Memory'],['reports','Reports'],['settings','Settings']
]

test('all screens fit supported widths and both themes',async({page},info)=>{
 test.skip(info.project.name!=='desktop','This sweep sets every requested viewport explicitly')
 test.setTimeout(120000)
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
   }
  }
 }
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
