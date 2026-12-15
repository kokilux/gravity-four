import {chromium} from 'playwright';import assert from 'node:assert/strict';import {readFileSync,writeFileSync} from 'node:fs';import {fileURLToPath} from 'node:url';
const ROOT=fileURLToPath(new URL('..',import.meta.url));
const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
try {
 const page=await browser.newPage({viewport:{width:1440,height:900}}),faults=[];page.on('pageerror',e=>faults.push(e.message));
 await page.goto('http://127.0.0.1:3000');await page.waitForFunction(()=>window.GravityFour);
 const initial=await page.evaluate(()=>GravityFour.getState());assert.equal(initial.size,9);assert.equal(initial.difficulty,'max');
 assert.equal(await page.locator('[data-difficulty="max"] span').textContent(),'30 SEC');assert.equal(await page.locator('[data-difficulty="deep"] span').textContent(),'6 SEC');
 await page.evaluate(()=>GravityFour.setDifficulty('quick'));for(const c of [4,4,4])await page.evaluate(c=>GravityFour.selectColumn(c),c);
 const before=await page.evaluate(()=>GravityFour.getState());await page.locator('#record-button').click();await page.waitForTimeout(240);
 const text=await page.locator('#record-text').inputValue();assert.ok(text.includes('9×9'));assert.ok(text.includes('列順（1始まり）：5, 5, 5'));assert.ok(text.includes('v1.4.0'));
 const record=await page.evaluate(()=>GravityFour.getRecord());assert.equal(record.size,9);assert.deepEqual(record.columns,before.log.map(x=>x.col+1));assert.equal(record.swapped,before.swapped);
 await page.locator('#record-copy-button').click();await page.locator('[data-close="record-dialog"]').click();assert.deepEqual((await page.evaluate(()=>GravityFour.getState())).board,before.board);
 await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
 await page.screenshot({path:ROOT+'/artifacts/challenge-mobile.png',fullPage:true});assert.deepEqual(faults,[]);await page.close();console.log('PASS: requested 9×9 default, 30-second MAX, record display/copy and mobile fit');
 const restricted=await browser.newPage({viewport:{width:1200,height:900}}),errors=[];restricted.on('pageerror',e=>errors.push(e.message));
 let html=readFileSync(ROOT+'/index.html','utf8').replace('<head>',`<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; worker-src 'none'">`);
 await restricted.setContent(html);await restricted.waitForFunction(()=>window.GravityFour);
 await restricted.evaluate(()=>GravityFour.newGame('human','quick',9));for(const c of [4,4,4])await restricted.evaluate(c=>GravityFour.selectColumn(c),c);
 const diag=await restricted.evaluate(()=>GravityFour.getDiagnostics());assert.equal(diag.transport,'main');assert.equal(diag.kind,'js');assert.equal(diag.main.js.tableEntries,262144);assert.ok(diag.main.js.totalSearches>=1);
 await restricted.evaluate(()=>{GravityFour.setDifficulty('max');window.__ticks=0;window.__timer=setInterval(()=>window.__ticks++,20);});
 await restricted.locator('#hint-button').click();await restricted.waitForFunction(()=>GravityFour.getState().busy);
 const ticks=await restricted.evaluate(()=>window.__ticks);await restricted.waitForTimeout(400);assert.ok((await restricted.evaluate(()=>window.__ticks))-ticks>=4);
 await restricted.locator('#record-button').click();await restricted.waitForTimeout(200);assert.ok(await restricted.locator('#record-dialog').isVisible());
 await restricted.locator('[data-close="record-dialog"]').click();await restricted.locator('#undo-button').click();const restored=await restricted.evaluate(()=>GravityFour.getState());assert.equal(restored.log.length,2);assert.equal(restored.busy,false);
 await restricted.waitForTimeout(500);assert.deepEqual((await restricted.evaluate(()=>GravityFour.getState())).board,restored.board);
 console.log('PASS: persistent fast JS under real CSP, responsive menus during MAX, safe hint cancellation');
 // Exercise the requested full budget in the same no-Worker/no-WASM viewer.
 const result=await restricted.evaluate(async()=>{
  const engine=createMainThreadEngine();await engine.ready();const board=Array(100).fill(0);board[40]=1;board[41]=1;board[50]=2;
  const initial=window.__ticks,result=await engine.analyze(board,2,30000,100,{size:9});return {result,timerTicks:window.__ticks-initial,kind:engine.getInfo().kind};
 });
 assert.equal(result.kind,'js');assert.ok(result.result.best>=0&&result.result.best<9);assert.ok(result.timerTicks>=100);assert.ok(result.result.elapsed<31500);
 if(!result.result.proven)assert.ok(result.result.elapsed>=29500);assert.ok(result.result.depth>=11);
 writeFileSync(ROOT+'/benchmarks/browser-max30-results.json',JSON.stringify(result,null,2)+'\n');console.log('PASS: full MAX budget in restricted viewer',JSON.stringify(result));
 assert.deepEqual(errors,[]);await restricted.close();console.log('ALL CHALLENGE BROWSER TESTS PASSED');
} finally {await browser.close();}
