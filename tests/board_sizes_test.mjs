import {chromium} from 'playwright';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const ROOT=fileURLToPath(new URL('..',import.meta.url));
const html=readFileSync(ROOT+'/index.html','utf8');
const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
const strict="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; worker-src 'none'";
const wasmPolicy="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; worker-src 'none'";
function restricted(policy){return html.replace('<head>','<head><meta http-equiv="Content-Security-Policy" content="'+policy+'">');}
function fastAnimations(){
  const original=window.setTimeout.bind(window);
  window.setTimeout=(fn,ms,...args)=>original(fn,(ms===400||ms===480)?10:ms,...args);
}
async function newPage(mode='worker-wasm') {
  const page=await browser.newPage({viewport:{width:1280,height:950}}),faults=[];
  page.on('pageerror',error=>faults.push(error.message));
  await page.addInitScript(fastAnimations);
  if(mode==='worker-wasm'){await page.goto('http://127.0.0.1:3000');}
  else {
    await page.evaluate(fastAnimations);
    const source=mode==='main-js'?restricted(strict):mode==='main-wasm'?restricted(wasmPolicy):html.replace('const data = Uint8Array.from(atob(',"throw new Error('JS-only worker test'); const data = Uint8Array.from(atob(");
    await page.setContent(source);
  }
  await page.waitForFunction(()=>window.GravityFour);
  return {page,faults};
}
const state=page=>page.evaluate(()=>GravityFour.getState());
async function applyOpening(page,size) {
  const center=Math.floor((size-1)/2);
  for(let k=0;k<3;k++)await page.evaluate(c=>GravityFour.selectColumn(c),center);
  const s=await state(page);assert.equal(s.stage,'playing');assert.equal(s.canPlay,true);assert.equal(s.turn,s.humanColor);
  assert.equal(s.humanColor,s.swapped?2:1);assert.equal(s.capacity,size*size);
  assert.deepEqual(s.log.slice(0,3).map(x=>[x.col,x.row,x.color]),[[center,0,1],[center,1,2],[center,2,1]]);
}
async function sizeUI(page,size) {
  assert.equal(await page.locator('.hole').count(),size*size);
  assert.equal(await page.locator('.column-hit').count(),size);
  assert.equal(await page.locator('#move-capacity').textContent(),'/ '+size*size);
  assert.equal(await page.locator('#rules-board-size').textContent(),size+'×'+size);
  assert.equal((await page.locator('#hero-board-size').textContent()),size+'×'+size);
  const cols=await page.evaluate(()=>getComputedStyle(document.querySelector('#board-matrix')).gridTemplateColumns.split(' ').length);
  assert.equal(cols,size);
}
async function matchToEnd(page,size) {
  for(let k=0;k<size*size;k++) {
    const s=await state(page);if(s.stage==='ended')return s;
    assert.equal(s.canPlay,true);
    const available=s.heights.map((h,c)=>h<size?c:-1).filter(c=>c>=0);
    await page.evaluate(c=>GravityFour.selectColumn(c),available[k%available.length]);
    const next=await state(page);
    for(const [i,piece] of next.board.entries())if(piece)assert.ok(Math.floor(i/10)<size&&i%10<size);
    for(const m of next.log)assert.ok(m.col>=0&&m.col<size&&m.row>=0&&m.row<size);
    assert.ok(next.log.length<=size*size);
  }
  throw new Error('Match did not end within the board capacity');
}
function drawPlan(size) {
  const color=(c,r)=>(r+2*c)%4<2?1:2,plan=[],h=Array(size).fill(0);
  const paired=size%2?size-3:size;
  for(let first=0;first<paired;first+=2) {
    while(h[first]<size||h[first+1]<size) {
      const turn=plan.length%2?2:1;
      const col=[first,first+1].filter(c=>h[c]<size&&color(c,h[c])===turn).sort((a,b)=>h[a]-h[b]||a-b)[0];
      assert.notEqual(col,undefined);h[col]++;plan.push(col);
    }
  }
  if(size%2) {
    const bad=new Set();
    function tail(heights) {
      if(heights.every(x=>x===size))return [];
      const key=heights.join(',');if(bad.has(key))return null;
      const turn=heights.reduce((a,b)=>a+b,0)%2?2:1;
      for(let i=0;i<3;i++)if(heights[i]<size&&color(paired+i,heights[i])===turn) {
        const next=heights.slice();next[i]++;const rest=tail(next);
        if(rest)return [paired+i,...rest];
      }
      bad.add(key);return null;
    }
    const rest=tail([0,0,0]);assert.ok(rest);plan.push(...rest);
  }
  assert.equal(plan.length,size*size);return plan;
}
try {
  // Actual settings, including pending changes that must not modify the current match.
  {
    const {page,faults}=await newPage();
    for(const size of [9,7,10]) {
      await page.locator('#new-game-button').click();
      await page.locator(`[data-board-size="${size}"]`).click();
      assert.equal(await page.locator(`[data-board-size="${size}"]`).getAttribute('aria-pressed'),'true');
      await page.locator('[data-starter="human"]').click();await page.locator('[data-setting-difficulty="quick"]').click();
      await page.locator('#start-game-button').click();await sizeUI(page,size);
      await applyOpening(page,size);
      const count=(await state(page)).log.length;await page.locator('#hint-button').click();
      await page.waitForFunction(()=>!GravityFour.getState().busy&&GravityFour.getState().canPlay);
      const hint=await state(page);assert.equal(hint.log.length,count);assert.ok(hint.hintCol>=0&&hint.hintCol<size);
      await page.locator('#undo-button').click();assert.equal((await state(page)).log.length,2);await sizeUI(page,size);
      await page.evaluate(c=>GravityFour.selectColumn(c),Math.floor((size-1)/2));
      const result=await matchToEnd(page,size);
      assert.ok([0,1,2].includes(result.winner));if(result.winner)assert.ok(result.winCells.length>=4);
      assert.equal(await page.locator('.column-hit:enabled').count(),0);
      const info=await page.evaluate(()=>GravityFour.getDiagnostics());assert.equal(info.kind,'wasm');assert.equal(info.recoveries,0);
      await page.locator('#undo-button').click();assert.equal((await state(page)).size,size);assert.equal((await state(page)).canPlay,true);
      console.log(`PASS: settings / gravity / swap / legal hint / complete match / undo at ${size}×${size}`);
    }
    // Switching sizes while a real search is active rejects old-size results.
    await page.evaluate(()=>GravityFour.newGame('human','quick',10));await applyOpening(page,10);
    await page.evaluate(()=>GravityFour.setDifficulty('max'));
    await page.evaluate(()=>{window.__pending=GravityFour.selectColumn(0);});
    await page.waitForFunction(()=>GravityFour.getState().busy);
    await page.locator('#new-game-button').click();await page.locator('[data-board-size="7"]').click();
    await page.locator('[data-setting-difficulty="quick"]').click();await page.locator('#start-game-button').click();
    await sizeUI(page,7);assert.equal((await state(page)).log.length,0);
    await page.waitForTimeout(6500);assert.equal((await state(page)).log.length,0);
    // Last-column key and arrow wrapping use seven columns, not ten.
    await page.locator('h1').click();await page.keyboard.press('0');assert.equal((await state(page)).log.length,0);
    await page.keyboard.press('7');await page.waitForFunction(()=>GravityFour.getState().canPlay);
    assert.equal((await state(page)).log[0].col,6);
    assert.deepEqual(faults,[]);await page.close();console.log('PASS: size-switch cancellation and size-aware keyboard');
  }
  // Each transport and both JavaScript fallbacks use the actual selected dimensions.
  for(const mode of ['main-wasm','main-js','worker-js']) {
    const {page,faults}=await newPage(mode);
    for(const size of [7,9,10]) {
      await page.evaluate(size=>GravityFour.newGame('human','quick',size),size);await sizeUI(page,size);await applyOpening(page,size);
      const before=(await state(page)).log.length;
      await page.evaluate(()=>GravityFour.selectColumn(0));
      const after=await state(page);assert.ok(after.stage==='ended'||after.canPlay);assert.ok(after.log.length>before);
      const info=await page.evaluate(()=>GravityFour.getDiagnostics());assert.equal(info.kind,mode.endsWith('js')?'js':'wasm');
      assert.equal(info.transport,mode.startsWith('main')?'main':'worker');
      // AI opening and either human ownership choice, using the same board size.
      await page.evaluate(size=>GravityFour.newGame('ai','quick',size),size);
      await page.waitForFunction(()=>GravityFour.getState().stage==='swap',null,{timeout:12000});
      assert.equal((await state(page)).log.length,3);await page.locator('#swap-dialog [data-swap="keep"]').click();
      assert.equal((await state(page)).humanColor,2);assert.equal((await state(page)).turn,2);
      await page.locator('#undo-button').click();await page.locator('#swap-dialog [data-swap="take"]').click();
      await page.waitForFunction(()=>GravityFour.getState().canPlay,null,{timeout:15000});
      const swapped=await state(page);assert.equal(swapped.humanColor,1);assert.equal(swapped.log[3].color,2);
      console.log(`PASS: ${mode}, ${size}×${size}, both openers / both color choices / AI response`);
    }
    assert.deepEqual(faults,[]);await page.close();
  }
  // Deliberate no-win fixtures fill every cell through the real game flow.
  // Only the test Worker is scripted. Production AI is unchanged.
  {
    const page=await browser.newPage({viewport:{width:1280,height:950}}),faults=[];
    page.on('pageerror',error=>faults.push(error.message));
    const plans=Object.fromEntries([7,9,10].map(size=>[size,drawPlan(size)]));
    await page.addInitScript(fastAnimations);
    await page.addInitScript(plans=>{
      window.__drawPlans=plans;
      window.Worker=class{
        constructor(){setTimeout(()=>this.onmessage?.({data:{type:'ready',engine:'js'}}),0);}
        postMessage(data){
          const count=data.board.filter(Boolean).length,best=window.__drawPlans[data.size][count];
          setTimeout(()=>{if(!this.stopped)this.onmessage?.({data:{type:'result',id:data.id,best,score:0,depth:1,reason:0,proven:false,nodes:1,elapsed:1,pv:[best],turn:data.turn,engine:'js'}});},0);
        }
        terminate(){this.stopped=true;}
      };
    },plans);
    await page.goto('http://127.0.0.1:3000');await page.waitForFunction(()=>window.GravityFour);
    for(const size of [7,9,10]) {
      await page.evaluate(size=>GravityFour.newGame('human','quick',size),size);
      const plan=plans[size];
      for(let step=0;step<size*size;step++) {
        const s=await state(page);if(s.stage==='ended')break;
        await page.evaluate(col=>GravityFour.selectColumn(col),plan[s.log.length]);
      }
      const s=await state(page);assert.equal(s.stage,'ended');assert.equal(s.winner,0);assert.equal(s.log.length,size*size);
      assert.deepEqual(s.heights,Array(size).fill(size));assert.equal(await page.locator('.column-hit.full').count(),size);
      assert.ok((await page.locator('#result-title').textContent()).includes(String(size*size)));
      assert.equal(await page.locator('#result-eyebrow').textContent(),'DRAW');
      console.log(`PASS: full ${size}×${size} draw after exactly ${size*size} legal drops; all columns disabled`);
    }
    assert.deepEqual(faults,[]);await page.close();
  }
  // Mobile layout and selection modal remain usable at both new sizes.
  {
    const {page,faults}=await newPage();await page.setViewportSize({width:390,height:844});
    for(const size of [9,7]) {
      await page.evaluate(size=>GravityFour.newGame('human','max',size),size);await sizeUI(page,size);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
      await page.screenshot({path:ROOT+`/artifacts/mobile-${size}.png`,fullPage:true});
      await page.locator('#new-game-button').click();assert.equal(await page.locator(`[data-board-size="${size}"]`).getAttribute('aria-pressed'),'true');
      if(size===7){await page.waitForTimeout(250);await page.screenshot({path:ROOT+'/artifacts/size-selector.png',fullPage:false});}
      await page.locator('[data-close="settings-dialog"]').click();
    }
    assert.deepEqual(faults,[]);await page.close();console.log('PASS: mobile layout and size selection');
  }
  console.log('ALL BOARD-SIZE BROWSER TESTS PASSED');
} finally {await browser.close();}
