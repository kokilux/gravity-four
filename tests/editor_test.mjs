import {chromium} from 'playwright';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {fileURLToPath} from 'node:url';
const ROOT=fileURLToPath(new URL('..',import.meta.url)),html=readFileSync(ROOT+'/index.html','utf8');
const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
const strict="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; worker-src 'none'",wasmPolicy="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; worker-src 'none'";
const state=page=>page.evaluate(()=>GravityFour.analysis.getState());
async function open(mode='worker-wasm',setup=null) {
 const page=await browser.newPage({viewport:{width:1440,height:900}}),faults=[];page.on('pageerror',error=>faults.push(error.message));
 if(setup)await page.addInitScript(setup);
 if(mode==='worker-wasm')await page.goto('http://127.0.0.1:3000');
 else {let source=mode==='main-js'||mode==='main-wasm'?html.replace('<head>','<head><meta http-equiv="Content-Security-Policy" content="'+(mode==='main-js'?strict:wasmPolicy)+'">'):html.replace('const data = Uint8Array.from(atob(',"throw new Error('Editor JS worker test'); const data = Uint8Array.from(atob(");await page.setContent(source);}
 await page.waitForFunction(()=>window.GravityFour);await page.locator('#mode-editor').click();return {page,faults};
}
async function load(page,board,size=9,turn=2){assert.equal(await page.evaluate(({board,size,turn})=>GravityFour.analysis.loadPosition(board,size,turn),{board,size,turn}),true);}
async function options(page,depth=3,timeLimit=1){await page.evaluate(({depth,timeLimit})=>{GravityFour.analysis.setDepth(depth);GravityFour.analysis.setTimeLimit(timeLimit);},{depth,timeLimit});}
try {
 for(const mode of ['worker-wasm','main-wasm','worker-js','main-js']) {
  const {page,faults}=await open(mode),match=await page.evaluate(()=>GravityFour.getState());
  assert.equal(match.mode,'analysis');assert.equal(match.canPlay,false);
  for(const size of [7,9,10]) {
   await page.evaluate(size=>{GravityFour.analysis.setSize(size);GravityFour.analysis.clear();},size);
   assert.equal(await page.locator('#editor-matrix .editor-cell').count(),size*size);
   assert.equal(await page.locator('#hero-board-size').textContent(),size+'×'+size);
   await page.locator('[data-editor-brush="1"]').click();await page.locator('[data-editor-turn="1"]').click();
   const c=size-1;for(let r=0;r<3;r++)await page.locator(`[data-editor-cell="${c*10+r}"]`).click();
   await page.locator('#editor-depth-number').fill('5');await page.locator('#editor-depth-number').press('Tab');await page.locator('#editor-time-limit').selectOption('1');
   const before=await state(page);await page.locator('#editor-search').click();await page.waitForFunction(()=>!GravityFour.analysis.getState().running&&GravityFour.analysis.getState().result);
   const after=await state(page);assert.deepEqual(after.board,before.board);assert.equal(after.result.best,c);assert.equal(after.result.score,99999);assert.equal(after.result.requestedDepth,5);
   assert.equal(await page.locator('#editor-best-col').textContent(),'第'+String(c+1).padStart(2,'0')+'列');assert.equal(await page.locator('#editor-matrix .hole.hint').count(),1);
   await page.locator('#editor-apply-best').click();let applied=await state(page);assert.equal(applied.board[c*10+3],1);assert.equal(applied.turn,2);assert.ok(applied.validation.winCells.length>=4);assert.equal(await page.locator('#editor-search').textContent(),'盤面を確認');
   await page.locator('#editor-undo').click();applied=await state(page);assert.equal(applied.board[c*10+3],0);assert.equal(applied.turn,1);assert.equal(applied.result,null);
   await page.locator('#editor-redo').click();assert.equal((await state(page)).board[c*10+3],1);await page.locator('#editor-undo').click();
   await page.evaluate(()=>GravityFour.analysis.clear());await page.locator('[data-editor-brush="2"]').click();await page.locator('[data-editor-turn="2"]').click();for(let r=0;r<3;r++)await page.locator(`[data-editor-cell="${c*10+r}"]`).click();
   const result=await page.evaluate(()=>GravityFour.analysis.search());assert.equal(result.best,c);assert.equal(result.turn,2);assert.equal(result.score,99999);
   assert.deepEqual((await page.evaluate(()=>GravityFour.getState())).board,match.board);
   console.log(`PASS: ${mode} ${size}×${size}, both brushes/sides, next winning move, no automatic placement, apply/undo/redo`);
  }
  // A non-terminal fixture must actually use the selected normal-search depth.
  const board=Array(100).fill(0);board[40]=1;board[41]=1;board[50]=2;await load(page,board);
  for(const depth of [1,3,6]){await options(page,depth);const result=await page.evaluate(()=>GravityFour.analysis.search());assert.equal(result.requestedDepth,depth);assert.equal(result.effectiveDepth,depth);assert.equal(result.depth,depth);assert.deepEqual((await state(page)).board,board);}
  console.log(`PASS: ${mode}, depth 1 / 3 / 6 forwarded to the actual solver`);
  await options(page,81,1);const bounded=await page.evaluate(()=>GravityFour.analysis.search());
  assert.equal(bounded.effectiveDepth,78);assert.ok(bounded.depth<78);assert.ok(bounded.elapsed>=800&&bounded.elapsed<1800);
  assert.ok((await page.locator('#editor-result-status').textContent()).includes('時間上限'));
  console.log(`PASS: ${mode}, time-capped deep analysis reports reached depth rather than claiming the target`);

  // Block floating pieces, completed fours and full draws BEFORE engine dispatch.
  await page.evaluate(()=>{GravityFour.analysis.clear();GravityFour.analysis.setBrush(1);});await page.locator('[data-editor-cell="4"]').click();assert.ok((await state(page)).validation.floating.length);assert.ok(await page.locator('#editor-search').isEnabled());assert.match(await page.locator('#editor-cache-note').textContent(),/下に空きマス/);assert.equal(await page.evaluate(()=>GravityFour.analysis.search()),null);
  await page.locator('#editor-compact').click();assert.equal((await state(page)).board[0],1);assert.equal((await state(page)).board[4],0);assert.ok((await state(page)).validation.valid);
  await page.locator('[data-editor-brush="0"]').click();await page.locator('[data-editor-cell="0"]').click();assert.equal((await state(page)).board[0],0);
  await page.evaluate(()=>{GravityFour.analysis.setBrush(1);GravityFour.analysis.setCell(0,0,1);});await page.locator('[data-editor-cell="0"]').click();assert.equal((await state(page)).board[0],0,'same-color click toggles removal');
  const won=Array(100).fill(0);for(let r=0;r<4;r++)won[r]=2;await load(page,won);assert.ok((await state(page)).validation.winCells.length>=4);assert.ok(await page.locator('#editor-search').isEnabled());
  const full=Array(100).fill(0);for(let c=0;c<9;c++)for(let r=0;r<9;r++)full[c*10+r]=(r+2*c)%4<2?1:2;await load(page,full);assert.equal((await state(page)).validation.remaining,0);assert.ok(await page.locator('#editor-search').isEnabled());assert.equal(await page.evaluate(()=>GravityFour.analysis.search()),null);
  const invalid=Array(100).fill(0);invalid[90]=1;const saved=(await state(page)).board;assert.equal(await page.evaluate(b=>GravityFour.analysis.loadPosition(b,9,1),invalid),false);assert.deepEqual((await state(page)).board,saved);
  // Editing while a long search runs is disabled; Stop and switching back must
  // cancel without a late result overwriting a newly edited draft or live match.
  await load(page,board);await options(page,40,120);await page.evaluate(()=>{window.__editorTask=GravityFour.analysis.search();});await page.waitForFunction(()=>GravityFour.analysis.getState().running);
  await page.waitForTimeout(150);assert.ok(await page.locator('#editor-depth-number').isDisabled());await page.locator('#editor-stop').click();assert.equal((await state(page)).running,false);
  await page.evaluate(()=>GravityFour.analysis.setCell(0,0,1));const changed=await state(page);assert.equal(changed.result,null);await page.waitForTimeout(500);assert.deepEqual((await state(page)).board,changed.board);assert.equal((await state(page)).result,null);
  await load(page,board);await page.evaluate(()=>{window.__editorTask2=GravityFour.analysis.search();});await page.waitForFunction(()=>GravityFour.analysis.getState().running);await page.locator('#mode-match').click();assert.equal((await page.evaluate(()=>GravityFour.getState())).mode,'match');assert.equal((await page.evaluate(()=>GravityFour.getState())).busy,false);assert.deepEqual((await page.evaluate(()=>GravityFour.getState())).board,match.board);
  assert.equal(await page.locator('.hole').count(),81,'hidden editor DOM is removed on return');await page.locator('#mode-editor').click();assert.deepEqual((await state(page)).board,board);
  assert.deepEqual(faults,[]);await page.close();console.log(`PASS: ${mode}, invalid-board checks, 120-second search cancellation and match preservation`);
 }
 // Copy a real match, edit only its draft, return, and continue the opening.
 {
  const {page,faults}=await open();await page.locator('#mode-match').click();await page.evaluate(()=>GravityFour.newGame('human','quick',9));for(const c of [4,5])await page.evaluate(c=>GravityFour.selectColumn(c),c);
  const before=await page.evaluate(()=>GravityFour.getState());await page.locator('#mode-editor').click();await page.locator('#editor-copy-match').click();assert.deepEqual((await state(page)).board,before.board);assert.equal((await state(page)).turn,before.turn);
  await page.locator('[data-editor-cell="0"]').click();assert.notDeepEqual((await state(page)).board,before.board);await page.locator('#mode-match').click();assert.deepEqual((await page.evaluate(()=>GravityFour.getState())).board,before.board);
  await page.evaluate(()=>GravityFour.selectColumn(4));assert.equal((await page.evaluate(()=>GravityFour.getState())).stage,'playing');assert.equal((await page.evaluate(()=>GravityFour.getState())).canPlay,true);
  assert.deepEqual(faults,[]);await page.close();console.log('PASS: copy current match / isolated draft / return and continue gameplay');
 }
 // Inspect the actual transport packet rather than trusting control labels.
 {
  const {page,faults}=await open('worker-wasm',()=>{window.__searchPackets=[];window.Worker=class{constructor(){setTimeout(()=>this.onmessage?.({data:{type:'ready',engine:'js'}}),0);}postMessage(data){window.__searchPackets.push(data);setTimeout(()=>this.onmessage?.({data:{type:'result',id:data.id,best:Math.floor(data.size/2),score:0,depth:data.maxDepth,reason:0,proven:false,nodes:1,elapsed:1,pv:[Math.floor(data.size/2)],turn:data.turn,engine:'js'}}),0);}terminate(){}};});
  await page.evaluate(()=>{GravityFour.analysis.setSize(7);GravityFour.analysis.setTurn(2);GravityFour.analysis.setDepth(8);GravityFour.analysis.setTimeLimit(5);});await page.evaluate(()=>GravityFour.analysis.search());
  const packet=await page.evaluate(()=>window.__searchPackets.at(-1));assert.equal(packet.mode,'position');assert.equal(packet.size,7);assert.equal(packet.turn,2);assert.equal(packet.maxDepth,8);assert.equal(packet.budget,5000);assert.equal(packet.board.length,100);
  await page.evaluate(()=>GravityFour.analysis.setDepth(999));assert.equal((await state(page)).depth,49);
  assert.deepEqual(faults,[]);await page.close();console.log('PASS: depth/side/size/time sent to Worker, numeric depth clamped to board capacity');
 }
 // Actual compact/mobile surface, plus offline standalone editor.
 {
  const {page,faults}=await open();await page.setViewportSize({width:390,height:844});await page.locator('[data-editor-size="7"]').click();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
  await page.locator('[data-editor-brush="1"]').click();for(const i of [0,1,2])await page.locator(`[data-editor-cell="${i}"]`).click();await options(page,5);await page.evaluate(()=>GravityFour.analysis.search());await page.screenshot({path:ROOT+'/artifacts/editor-mobile.png',fullPage:true});
  await page.setViewportSize({width:1440,height:900});await page.screenshot({path:ROOT+'/artifacts/editor-desktop.png',fullPage:true});assert.deepEqual(faults,[]);await page.close();
  const offline=await browser.newPage();await offline.goto('file://'+ROOT+'/index.html');await offline.waitForFunction(()=>window.GravityFour);await offline.evaluate(()=>{GravityFour.analysis.enter();GravityFour.analysis.setTimeLimit(1);GravityFour.analysis.setDepth(2);});const r=await offline.evaluate(()=>GravityFour.analysis.search());assert.ok(r.best>=0&&r.best<9);await offline.close();console.log('PASS: mobile fit, editable buttons and standalone offline analysis');
 }
 console.log('ALL POSITION EDITOR TESTS PASSED');
} finally {await browser.close();}
