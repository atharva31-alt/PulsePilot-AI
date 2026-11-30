import {defineConfig,devices} from '@playwright/test'
const external=process.env.PULSE_TEST_URL
const baseURL=external||'http://127.0.0.1:5187'
export default defineConfig({
 testDir:'./tests',testMatch:'*.spec.ts',workers:1,timeout:30000,
 use:{baseURL,launchOptions:{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE},screenshot:'only-on-failure'},
 projects:[{name:'desktop',use:{...devices['Desktop Chrome'],viewport:{width:1440,height:1000}}},{name:'mobile',use:{...devices['Pixel 7']}}],
 webServer:external?undefined:{command:'npm start',url:baseURL,env:{PORT:'5187',HOST:'127.0.0.1',PULSE_DB:':memory:',TRUEFORGE_ENABLED:'false',TRUEFORGE_INVESTIGATION:'false',TRUEFORGE_NATIVE_APPROVAL:'false'}}
})
