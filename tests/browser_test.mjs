import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const ROOT=fileURLToPath(new URL('..',import.meta.url));
const browser=await chromium.launch({headless:true,args:['--no-sandbox']});
const page=await browser.newPage({viewport:{width:1440,height:1000},deviceScaleFactor:1});
const errors=[];page.on('pageerror',e=>errors.push(e.message));
const logs=[];page.on('console',m=>{if(m.type()==='error')logs.push(m.text());});
const state=()=>page.evaluate(()=>GravityFour.getState());
const readyToPlay=()=>page.waitForFunction(()=>GravityFour.getState().canPlay||GravityFour.getState().stage==='ended',{},{timeout:20000});
async function reset(opener='human',level='quick') {
  await page.evaluate(({opener,level})=>GravityFour.newGame(opener,level),{opener,level});
}
async function move(col) {
  await page.waitForFunction(()=>GravityFour.getState().canPlay);
  await page.locator(`[data-col="${col}"]`).click();
  await page.waitForFunction(()=>!GravityFour.getState().busy&&GravityFour.getState().canPlay||GravityFour.getState().stage==='ended',{},{timeout:20000});
}
try {
  await page.goto('http://127.0.0.1:3000');await page.waitForFunction(()=>window.GravityFour);
  assert.equal((await state()).size,9);assert.equal(await page.locator('[data-difficulty="max"] span').textContent(),'30 SEC');
  await page.evaluate(()=>GravityFour.newGame('human','max',10));
  assert.equal((await state()).difficulty,'max');assert.equal((await state()).board.length,100);
  assert.equal(await page.locator('.hole').count(),100);assert.equal(await page.locator('.column-hit').count(),10);
  assert.equal(await page.locator('#hint-button').isDisabled(),true);
  await page.screenshot({path:ROOT+'/artifacts/desktop-final.png',fullPage:true});
  await page.setViewportSize({width:1440,height:900});
  await page.screenshot({path:ROOT+'/artifacts/laptop-final.png',fullPage:true});
  const sizing=await page.evaluate(()=>({w:innerWidth,s:document.documentElement.scrollWidth,b:document.querySelector('#board-area').getBoundingClientRect().bottom}));
  assert.equal(sizing.w,sizing.s);assert.ok(sizing.b<900,'Full board fits laptop height');
  console.log('PASS: initial board, default MAX, laptop sizing',sizing);

  // Three opening stones are all controlled by the opening player.
  await reset();await move(4);await move(4);
  let s=await state();assert.equal(s.openingStep,2);assert.equal(s.board[40],1);assert.equal(s.board[41],2);
  await move(4);s=await state();
  assert.equal(s.stage,'playing');assert.equal(s.board[42],1);assert.equal(s.turn,s.humanColor);
  assert.equal(s.humanColor,s.swapped?2:1);assert.ok([3,4].includes(s.log.length));
  console.log('PASS: human opening, gravity, automatic AI color choice',s.swapped);

  // Hints do not play a stone and use the human's selected color.
  const n=s.log.length;await page.locator('#hint-button').click();await readyToPlay();s=await state();
  assert.equal(s.log.length,n);assert.ok(s.hintCol>=0&&s.hintCol<10);
  assert.equal(await page.locator('.hole.hint').count(),1);
  console.log('PASS: legal hint, no game-state mutation');

  // Cancel a thirty-second normal search with undo. A late response may not reappear.
  await page.evaluate(()=>GravityFour.setDifficulty('max'));
  const before=await state(),legal=before.heights.findIndex(h=>h<10);
  await page.locator(`[data-col="${legal}"]`).click();
  await page.waitForFunction(()=>GravityFour.getState().busy,{},{timeout:3000});
  await page.locator('#undo-button').click();
  s=await state();assert.deepEqual(s.board,before.board);assert.equal(s.turn,s.humanColor);assert.equal(s.busy,false);
  await page.waitForTimeout(6500);assert.deepEqual((await state()).board,before.board);
  console.log('PASS: undo cancels worker and rejects stale results');

  // AI opening, human keeps second color. Inspecting the board is not a choice.
  await reset('ai');await page.waitForFunction(()=>GravityFour.getState().stage==='swap',{},{timeout:10000});
  assert.equal((await state()).log.length,3);assert.ok(await page.locator('#swap-dialog').isVisible());
  await page.locator('[data-close="swap-dialog"]').click();
  assert.equal((await state()).stage,'swap');assert.ok(await page.locator('#swap-inline').isVisible());
  await page.locator('#swap-inline [data-swap="keep"]').click();s=await state();
  assert.equal(s.humanColor,2);assert.equal(s.turn,2);assert.equal(s.log.length,3);assert.equal(s.canPlay,true);
  await page.locator('#undo-button').click();s=await state();assert.equal(s.stage,'swap');assert.equal(s.log.length,3);
  assert.ok(await page.locator('#swap-dialog').isVisible());
  // Human takes first: the next stone still belongs to second/cyan, now the AI.
  await page.locator('#swap-dialog [data-swap="take"]').click();await readyToPlay();s=await state();
  assert.equal(s.humanColor,1);assert.equal(s.turn,1);assert.equal(s.log.length,4);assert.equal(s.log[3].color,2);
  await page.locator('#undo-button').click();s=await state();assert.equal(s.stage,'swap');assert.equal(s.log.length,3);
  console.log('PASS: both human swap choices, turn/color ownership, undo choice');
  await page.locator('#swap-dialog [data-swap="keep"]').click();

  // A complete match against a naive opponent. All states obey gravity and alternation.
  for(let k=0;k<50;k++) {
    s=await state();if(s.stage==='ended')break;
    const legal=s.heights.map((h,c)=>h<10?c:-1).filter(c=>c>=0);
    const col=legal[k%legal.length];await move(col);s=await state();
    for(let c=0;c<10;c++)for(let r=0;r<10;r++)assert.equal(s.board[c*10+r]!==0,r<s.heights[c]);
    for(let i=3;i<s.log.length;i++)assert.equal(s.log[i].color,i%2?2:1);
  }
  s=await state();assert.equal(s.stage,'ended');assert.ok(s.winner===1||s.winner===2||s.winner===0);
  if(s.winner)assert.ok(s.winCells.length>=4);
  assert.ok(await page.locator('#result-banner').isVisible());assert.equal(await page.locator('.column-hit:enabled').count(),0);
  await page.waitForFunction(()=>!document.querySelector('.disc.drop'));
  await page.screenshot({path:ROOT+'/artifacts/game-over.png',fullPage:true});
  console.log('PASS: complete match / correct result', {winner:s.winner,moves:s.log.length,winCells:s.winCells});
  await page.locator('#undo-button').click();assert.equal((await state()).stage,'playing');await readyToPlay();
  assert.ok((await state()).canPlay);console.log('PASS: undo after game over');

  // Real settings/rules buttons and mobile layout.
  await page.locator('#new-game-button').click();await page.locator('[data-starter="human"]').click();
  await page.locator('[data-setting-difficulty="max"]').click();await page.locator('#start-game-button').click();
  s=await state();assert.equal(s.log.length,0);assert.equal(s.difficulty,'max');assert.equal(s.opener,'human');
  await page.locator('#rules-button').click();assert.ok(await page.locator('#rules-dialog').isVisible());
  await page.locator('#rules-dialog .primary-button').click();assert.equal(await page.locator('#rules-dialog').isVisible(),false);
  await page.setViewportSize({width:390,height:844});await page.screenshot({path:ROOT+'/artifacts/mobile-final.png',fullPage:true});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
  await page.locator('h1').click();await page.keyboard.press('5');
  await page.waitForFunction(()=>GravityFour.getState().canPlay);assert.equal((await state()).board[40],1);
  await page.keyboard.press('ArrowRight');await page.keyboard.press('Enter');
  await page.waitForFunction(()=>GravityFour.getState().canPlay);assert.equal((await state()).log.length,2);
  console.log('PASS: settings, rules, mobile fit, keyboard input');

  // Offline file uses no server at all.
  const offline=await browser.newPage({viewport:{width:1200,height:900}});
  await offline.goto('file://'+ROOT+'/index.html');await offline.waitForFunction(()=>window.GravityFour);
  await offline.evaluate(()=>GravityFour.newGame('ai','quick'));
  await offline.waitForFunction(()=>GravityFour.getState().stage==='swap',{},{timeout:10000});
  assert.equal(await offline.locator('#engine-badge-text').textContent(),'LOCAL ENGINE');
  assert.equal((await offline.evaluate(()=>GravityFour.getState())).log.length,3);
  await offline.close();console.log('PASS: downloaded HTML works fully offline');

  // Simulate the allow-scripts-only, opaque-origin file viewer.
  const sandbox=await browser.newPage();await sandbox.setContent('<body></body>');
  const html=readFileSync(ROOT+'/index.html','utf8');
  await sandbox.evaluate(html=>{const iframe=document.createElement('iframe');iframe.sandbox='allow-scripts';iframe.srcdoc=html;iframe.style='width:100%;height:900px;border:0';document.body.append(iframe);},html);
  const frame=sandbox.frames()[1];await frame.waitForFunction(()=>window.GravityFour);
  await frame.evaluate(()=>GravityFour.newGame('ai','quick'));
  await frame.waitForFunction(()=>GravityFour.getState().stage==='swap',{},{timeout:10000});
  assert.equal((await frame.evaluate(()=>GravityFour.getState())).log.length,3);
  await sandbox.close();console.log('PASS: sandboxed viewer with no network / opaque origin');

  // Independent client win checks, including both diagonal directions.
  const ruleChecks=await page.evaluate(()=>{
    const lengths=[];
    for(const [dc,dr] of [[1,0],[0,1],[1,1],[1,-1]]) {
      const b=Array(100).fill(0),c=1,r=dr<0?4:1;
      for(let k=0;k<4;k++)b[(c+k*dc)*10+r+k*dr]=1;
      lengths.push(GravityFour.rules.winningLine(b,c,r,1).length);
    }
    const b=Array(100).fill(0);for(let r=0;r<10;r++)b[r]=r%2+1;
    return {lengths,height:GravityFour.rules.columnHeight(b,0)};
  });
  assert.deepEqual(ruleChecks,{lengths:[4,4,4,4],height:10});
  console.log('PASS: independent client four-direction checks and full column');

  // Deliberately disable WASM inside the worker to exercise the fallback.
  const compat=await browser.newPage();
  const compatHTML=html.replace('const data = Uint8Array.from(atob(',"throw new Error('Compatibility-path test'); const data = Uint8Array.from(atob(");
  await compat.setContent(compatHTML);await compat.waitForFunction(()=>window.GravityFour);
  await compat.waitForFunction(()=>document.querySelector('#engine-badge-text').textContent==='JS COMPAT MODE');
  await compat.evaluate(()=>GravityFour.newGame('ai','quick'));
  await compat.waitForFunction(()=>GravityFour.getState().stage==='swap',{},{timeout:12000});
  assert.equal((await compat.evaluate(()=>GravityFour.getState())).log.length,3);
  await compat.locator('#swap-dialog [data-swap="keep"]').click();
  await compat.evaluate(()=>GravityFour.selectColumn(0));
  await compat.waitForFunction(()=>GravityFour.getState().canPlay||GravityFour.getState().stage==='ended',{},{timeout:10000});
  assert.equal((await compat.evaluate(()=>GravityFour.getState())).log.length,5);
  await compat.close();console.log('PASS: JS compatibility engine opens and plays legally');

  assert.deepEqual(errors,[]);assert.deepEqual(logs,[]);
  console.log('ALL BROWSER TESTS PASSED');
} finally {await browser.close();}
