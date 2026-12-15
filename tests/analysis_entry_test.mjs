import {chromium} from 'playwright';import {readFileSync} from 'node:fs';import assert from 'node:assert/strict';
const root=new URL('../',import.meta.url),browser=await chromium.launch({headless:true,args:['--no-sandbox']});
try {
 for(const restricted of [false,true]) {
  const page=await browser.newPage({viewport:{width:1280,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  if(restricted){let html=readFileSync(new URL('analysis.html',root),'utf8');html=html.replace('<head>',`<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; worker-src 'none'">`);await page.setContent(html);}
  else await page.goto(new URL('analysis.html',root).href);
  await page.waitForFunction(()=>window.GravityFour?.getState().mode==='analysis');
  assert.ok(await page.locator('#editor-view').isVisible());assert.ok(!(await page.locator('#match-view').isVisible()));
  for(const i of [0,1,2])await page.locator(`[data-editor-cell="${i}"]`).click();
  await page.locator('#editor-depth-number').fill('6');await page.locator('#editor-depth-number').press('Tab');await page.locator('#editor-time-limit').selectOption('1');
  const before=await page.evaluate(()=>GravityFour.analysis.getState().board);
  await page.locator('#editor-search').click();await page.waitForFunction(()=>GravityFour.analysis.getState().result&&!GravityFour.analysis.getState().running);
  const result=await page.evaluate(()=>GravityFour.analysis.getState());assert.equal(result.result.best,0);assert.equal(result.result.requestedDepth,6);assert.deepEqual(result.board,before);assert.equal(result.result.score,99999);
  await page.locator('#mode-match').click();assert.equal(await page.evaluate(()=>GravityFour.getState().mode),'match');assert.equal(await page.evaluate(()=>GravityFour.getState().log.length),0);
  assert.deepEqual(errors,[]);await page.close();console.log('PASS: analysis-first entry, editing, depth control and search',restricted?'under strict CSP':'offline');
 }
 const match=await browser.newPage();await match.goto(new URL('index.html',root).href);await match.waitForFunction(()=>window.GravityFour);assert.equal(await match.evaluate(()=>GravityFour.getState().mode),'match');await match.close();
 console.log('PASS: regular game retains its match-first entry');
} finally {await browser.close();}
