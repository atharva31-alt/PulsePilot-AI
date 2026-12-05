import {expect,test} from '@playwright/test'

test('onboard and inspect a service on narrow screens in both themes',async({page},info)=>{
 let services:any[]=[]
 await page.route('**/api/monitoring',async route=>{
  if(route.request().method()==='POST'){
   const input=route.request().postDataJSON()
   expect(input).toMatchObject({name:'Public storefront',url:'https://example.com/',interval:60})
   const last={id:'check-1',outcome:'healthy',httpStatus:200,responseMs:56,checkedAt:'2026-12-05T13:00:00Z'}
   services=[{...input,id:'example-1',last,checks:1,successes:1,failures:0,responses:1,responseTotal:56,history:[last]}]
   return route.fulfill({json:services[0]})
  }
  await route.fulfill({json:{services,incidents:[]}})
 })
 await page.route('**/api/monitoring/example-1',async route=>{
  const input=route.request().postDataJSON()
  if(input.action==='check')return route.fulfill({json:services[0].last})
  if(input.action==='remove')services=[]
  else if(input.action==='pause')services[0].paused=true
  else if(input.action==='resume')services[0].paused=false
  else if(input.action==='edit')Object.assign(services[0],input.service)
  await route.fulfill({json:services[0]||{removed:true}})
 })
 await page.goto('/#connected-services')
 await expect(page.getByRole('heading',{name:'Connected Services'})).toBeVisible()
 await page.getByRole('button',{name:'Connect your first service'}).click()
 const dialog=page.getByRole('dialog',{name:'Connect service'})
 await dialog.getByLabel('Service name').fill('Public storefront')
 await dialog.getByLabel('Website URL').fill('https://example.com/')
 await dialog.getByRole('button',{name:'Connect service'}).click()
 await expect(page.getByRole('status')).toContainText('Service registered')
 await page.setViewportSize({width:1440,height:900})
 await page.screenshot({path:info.outputPath('connected-services-desktop-dark.png'),fullPage:true})
 await page.setViewportSize({width:390,height:900})
 await page.screenshot({path:info.outputPath('connected-services-mobile-dark.png'),fullPage:true})
 await page.getByRole('button',{name:/Public storefront/}).click()
 await expect(page.getByRole('heading',{name:'Availability history'})).toBeVisible()
 await page.getByRole('button',{name:'Toggle color theme'}).click()
 for(const width of [320,360,375,390,414,768,1024,1280,1440,1920]){
  await page.setViewportSize({width,height:900})
  expect(await page.evaluate(()=>document.documentElement.scrollWidth),String(width)).toBeLessThanOrEqual(width)
 }
 await page.setViewportSize({width:1440,height:900})
 await page.screenshot({path:info.outputPath('service-details-desktop-light.png'),fullPage:true})
 await page.setViewportSize({width:390,height:900})
 await page.screenshot({path:info.outputPath('service-details-mobile-light.png'),fullPage:true})
 await page.getByRole('button',{name:'Run health check'}).click()
 await expect(page.getByRole('status')).toContainText('Check completed · Healthy')
 await page.getByRole('button',{name:'Pause',exact:true}).click()
 await expect(page.getByRole('button',{name:'Resume',exact:true})).toBeVisible()
 await page.getByRole('button',{name:'Resume',exact:true}).click()
 await page.getByRole('button',{name:'Edit settings'}).click()
 const longName='Storefront-'+ 'x'.repeat(65)
 await page.getByLabel('Service name').fill(longName)
 await page.getByRole('button',{name:'Save settings'}).click()
 await expect(page.getByRole('heading',{name:longName})).toBeVisible()
 await page.setViewportSize({width:320,height:840})
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320)
 await page.getByRole('button',{name:'Remove service'}).click()
 await page.getByRole('dialog',{name:'Remove service'}).getByRole('button',{name:'Remove service'}).click()
 await expect(page.getByRole('button',{name:'Connect your first service'})).toBeVisible()
})

test('shows DNS failure as a local check result with safe diagnostics',async({page})=>{
 const last={id:'check-dns',outcome:'dns_failure',httpStatus:null,responseMs:52,checkedAt:'2026-12-05T13:00:00Z',
  diagnostics:{phase:'dns',dnsMethod:'system',dnsDurationMs:50,dnsErrorCode:'ENOTFOUND'}}
 const service={id:'storefront',name:'Storefront',url:'https://example.com/',interval:60,timeoutMs:5000,
  statusMin:200,statusMax:399,threshold:3,latencyMs:0,checks:3,failures:3,successes:0,history:[last],last}
 await page.route('**/api/monitoring',route=>route.fulfill({json:{services:[service],incidents:[]}}))
 await page.goto('/#connected-services?id=storefront')
 await expect(page.getByText('Degraded',{exact:true})).toBeVisible()
 await expect(page.getByText('The monitoring machine could not resolve this hostname. Other networks may still be able to reach it.').filter({visible:true})).toBeVisible()
 await expect(page.getByText(/DNS system · DNS 50 ms · DNS error ENOTFOUND/).filter({visible:true})).toBeVisible()
 await page.getByText('DNS resolution failed',{exact:true}).click()
 await expect(page.getByText(/DNS system · DNS 50 ms · DNS error ENOTFOUND/).filter({visible:true})).toHaveCount(2)
})

test('labels a recorded HTTP expectation mismatch independently of reachability',async({page})=>{
 const last={id:'check-http',outcome:'unexpected_status',httpStatus:403,responseMs:85,checkedAt:'2026-12-05T13:00:00Z',
  diagnostics:{phase:'http',dnsDurationMs:15,httpDurationMs:70}}
 const service={id:'storefront',name:'Storefront',url:'https://example.com/',interval:60,timeoutMs:5000,
  statusMin:200,statusMax:399,threshold:3,latencyMs:0,checks:4,failures:3,successes:1,history:[last],last}
 await page.route('**/api/monitoring',route=>route.fulfill({json:{services:[service],incidents:[]}}))
 await page.goto('/#connected-services?id=storefront')
 await expect(page.getByText('Degraded',{exact:true})).toBeVisible()
 await expect(page.getByText('HTTP status mismatch',{exact:true})).toBeVisible()
 await expect(page.getByText('Observed uptime · 1 passed out of 4 recorded checks.')).toBeVisible()
 await expect(page.getByText('The endpoint responded with an HTTP status outside the configured range.').filter({visible:true})).toBeVisible()
})
