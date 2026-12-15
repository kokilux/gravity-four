import {readFileSync} from 'node:fs';import vm from 'node:vm';import assert from 'node:assert/strict';import {performance} from 'node:perf_hooks';import {chromium} from 'playwright';
const ROOT=new URL('../',import.meta.url),read=p=>readFileSync(new URL(p,ROOT),'utf8');
const {instance}=await WebAssembly.instantiate(readFileSync(new URL('src/engine.wasm',ROOT)),{env:{now:()=>performance.now(),progress:()=>{}}});const e=instance.exports;e.initialize();e.set_decision_policy(1);
const memory=new Uint8Array(e.memory.buffer,e.get_input_pointer(),100);
const ctx=vm.createContext({performance,setTimeout,console,Map,Uint8Array,Uint32Array,Int8Array,Int16Array,Int32Array});vm.runInContext(read('src/geometry.js')+'\n'+read('src/strong-js.js'),ctx);const js=vm.runInContext('createStrongJavaScriptEngine()',ctx);
function fixture(size,ownWin=false){const b=Array(100).fill(0);for(const i of [40,41,42])b[i]=2;for(const c of [0,2,size-1])b[c*10]=1;if(ownWin){b.fill(0);for(const i of [20,21,22])b[i]=1;for(const i of [40,41,42])b[i]=2;}return b;}
for(const size of [7,9,10]) {
 e.set_size(size);const b=fixture(size);memory.set(b);const started=performance.now();assert.equal(e.search(0,30000,100),4);assert.ok(performance.now()-started<150);assert.equal(e.get_reason(),2);assert.equal(e.get_forced_move(),1);assert.equal(e.get_proven(),0);assert.equal(e.get_score(),0);assert.equal(e.get_nodes(),1);
 let r=await js.search(b,1,30000,100,{size,quickDecisions:true});assert.equal(r.best,4);assert.equal(r.forcedMove,true);assert.equal(r.proven,false);assert.equal(r.nodes,1);assert.ok(r.elapsed<150);
 const win=fixture(size,true);memory.set(win);assert.equal(e.search(0,30000,100),2);assert.equal(e.get_score(),99999);assert.equal(e.get_forced_move(),0);r=await js.search(win,1,30000,100,{size,quickDecisions:true});assert.equal(r.best,2);assert.equal(r.proven,true);assert.equal(r.score,99999);
 const loss=Array(100).fill(0);for(const c of [2,3,4])loss[c*10]=2;memory.set(loss);e.search(0,30000,100);assert.equal(e.get_reason(),3);assert.equal(e.get_forced_move(),0);assert.ok(e.get_score()<0);r=await js.search(loss,1,30000,100,{size,quickDecisions:true});assert.ok(r.score<0);assert.equal(r.forcedMove,undefined);
 const quiet=Array(100).fill(0);quiet[30]=1;quiet[31]=1;quiet[50]=2;memory.set(quiet);e.search(1,100,3);assert.equal(e.get_forced_move(),0);r=await js.search(quiet,2,100,3,{size,quickDecisions:true});assert.ok(!r.forcedMove);assert.equal(r.proven,false);
 console.log(`PASS: ${size}×${size}, unique defense in one node, immediate win takes priority, double-threat loss not mislabelled, ordinary positions still searched`);
}
const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
try {
 for(const kind of ['worker-wasm','main-wasm','worker-js','main-js']) {
  const page=await browser.newPage({viewport:{width:1280,height:900}}),errors=[];page.on('pageerror',err=>errors.push(err.message));let html=read('fast-move.html');
  if(kind==='main-js'||kind==='main-wasm')html=html.replace('<head>',`<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' ${kind==='main-wasm'?"'wasm-unsafe-eval'":''}; style-src 'unsafe-inline'; worker-src 'none'">`);
  if(kind==='worker-js')html=html.replace('const data = Uint8Array.from(atob(',"throw new Error('Quick JS worker test'); const data = Uint8Array.from(atob(");
  await page.setContent(html);await page.waitForFunction(()=>window.GravityFour?.getState().mode==='analysis');const b=fixture(9);
  await page.evaluate(b=>{GravityFour.analysis.loadPosition(b,9,1);GravityFour.analysis.setDepth(60);GravityFour.analysis.setTimeLimit(30);},b);
  assert.ok(await page.locator('#editor-auto-play').isChecked());const result=await page.evaluate(()=>GravityFour.analysis.search());const s=await page.evaluate(()=>GravityFour.analysis.getState());
  assert.equal(result.forcedMove,true);assert.equal(result.applied,true);assert.equal(s.board[43],1);assert.equal(s.turn,2);assert.equal(s.validation.pieces,7);assert.ok(result.elapsed<500);assert.ok(await page.locator('#editor-apply-best').isDisabled());assert.equal(await page.locator('#editor-result-status').textContent(),'即決・1手配置済み');assert.ok((await page.locator('#editor-score').textContent()).includes('未評価'));
  await page.waitForTimeout(150);assert.equal((await page.evaluate(()=>GravityFour.analysis.getState())).validation.pieces,7,'auto decision must not start a second search or move');
  await page.locator('#editor-undo').click();assert.deepEqual((await page.evaluate(()=>GravityFour.analysis.getState())).board,b);
  await page.locator('#editor-auto-play').uncheck();const manual=await page.evaluate(()=>GravityFour.analysis.search());assert.equal(manual.forcedMove,true);assert.ok(!manual.applied);assert.deepEqual((await page.evaluate(()=>GravityFour.analysis.getState())).board,b);
  await page.evaluate(()=>GravityFour.analysis.setAutoPlay(true));const win=fixture(9,true);await page.evaluate(b=>GravityFour.analysis.loadPosition(b,9,1),win);const wr=await page.evaluate(()=>GravityFour.analysis.search());assert.equal(wr.best,2);assert.equal(wr.applied,true);assert.equal((await page.evaluate(()=>GravityFour.analysis.getState())).board[23],1);
  const quiet=Array(100).fill(0);quiet[40]=1;quiet[41]=1;quiet[50]=2;await page.evaluate(b=>{GravityFour.analysis.loadPosition(b,9,2);GravityFour.analysis.setDepth(3);GravityFour.analysis.setTimeLimit(1);},quiet);const qr=await page.evaluate(()=>GravityFour.analysis.search());assert.ok(!qr.applied);assert.deepEqual((await page.evaluate(()=>GravityFour.analysis.getState())).board,quiet);
  assert.deepEqual(errors,[]);await page.close();console.log('PASS:',kind,'short-circuit propagated end to end, one automatic move only, opt-out and Undo, no heuristic auto-play');
 }
 const demo=await browser.newPage();await demo.goto(new URL('fast-move-demo.html',ROOT).href);await demo.waitForFunction(()=>GravityFour.analysis.getState().result?.applied);const ds=await demo.evaluate(()=>GravityFour.analysis.getState());assert.equal(ds.board[43],1);assert.equal(ds.turn,2);assert.equal(ds.result.forcedMove,true);await demo.screenshot({path:new URL('artifacts/quick-move-demo.png',ROOT).pathname,fullPage:true});await demo.close();
 console.log('PASS: working demonstration executes the unique fifth-column defense on opening');
 console.log('ALL QUICK DECISION TESTS PASSED');
} finally {await browser.close();}
