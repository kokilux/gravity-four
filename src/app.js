(() => {
'use strict';
const $ = id => document.getElementById(id);
const COLOR = {1:{name:'オレンジ',short:'先手',hex:'#ff8258',rgb:'255,130,88'},2:{name:'シアン',short:'後手',hex:'#64d6df',rgb:'100,214,223'}};
const LEVELS = {
  quick:{label:'軽量',code:'QUICK',budget:400,swap:300,opening:700},
  deep:{label:'強い',code:'DEEP',budget:6000,swap:2000,opening:4000},
  max:{label:'最強',code:'MAX',budget:30000,swap:6000,opening:8000}
};
const clone = obj => JSON.parse(JSON.stringify(obj));
const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
let matchType='ai',settingsMatchType='ai';
let difficulty='max', soundEnabled=false,boardSize=9,uiMode='match',positionEditor=null;
try { const pref=localStorage.getItem('gravity-four-level-v2'); if(LEVELS[pref])difficulty=pref; const size=Number(localStorage.getItem('gravity-four-size'));if(GRAVITY_BOARD_SIZES.includes(size))boardSize=size; } catch {}
let game, decisions=[], session=0, selectedCol=-1, hintCol=-1, animating=false, fallingCell=-1;
let lastAnalysis=null, currentStats=null, busy=false, busyMode=null, busyStarted=0, busyBudget=0;
let worker=null, workerURL=null, engineKind='wasm', activeJob=null, jobCounter=0, busyTimer=null, toastTimer=null;
let workerReady=false,workerReadyTimer=null,searchWatchdog=null,useMainEngine=false,mainEngine=null;
const diagnostics={version:'1.4.0',recoveries:0,lastError:null,events:[]};
let settingsStarter='human', settingsDifficulty=difficulty,settingsSize=boardSize, swapPromptOffered=false, audioContext=null;
const cells=[], columnButtons=[];
class Cancelled extends Error {}

/* UI-independent rule helpers. Rows count upward from the bottom. */
function columnHeight(board,col,size=game?.size||boardSize) {let r=0;while(r<gravityHeight(size)&&board[col*10+r])r++;return r;}
function winningLine(board,col,row,color,size=game?.size||boardSize) {
  if(col<0||col>=size||row<0||row>=gravityHeight(size)||board[col*10+row]!==color)return [];
  const all=new Set();
  for(const [dc,dr] of [[1,0],[0,1],[1,1],[1,-1]]) {
    const line=[col*10+row];
    for(const sign of [-1,1])for(let k=1;k<size;k++) {
      const c=col+dc*k*sign,r=row+dr*k*sign;
      if(c<0||c>=size||r<0||r>=gravityHeight(size)||board[c*10+r]!==color)break;
      line.push(c*10+r);
    }
    if(line.length>=4)for(const i of line)all.add(i);
  }
  return Array.from(all);
}
function makeEmptyGame(opener,size) {
  return {size,capacity:gravityCapacity(size),board:Array(100).fill(0),heights:Array(size).fill(0),log:[],turn:1,
    stage:'opening',openingStep:0,opener,humanColor:opener==='human'?1:2,
    swapped:null,winner:null,winCells:[]};
}
function humanCanPlay() {
  return uiMode==='match'&&!busy&&!animating&&((game.stage==='opening'&&game.opener==='human'&&game.openingStep<3)
    ||(game.stage==='playing'&&(matchType==='local'||game.turn===game.humanColor)));
}
function inputColor() {if(matchType==='local')return game.turn;return game.stage==='opening'?[1,2,1][Math.min(game.openingStep,2)]:game.humanColor;}
function saveDecision() {decisions.push({game:clone(game),analysis:clone(lastAnalysis)});}
function placePiece(col,color) {
  if(col<0||col>=game.size||game.heights[col]>=gravityHeight(game.size))throw new Error('置けない列です');
  const row=game.heights[col]++,idx=col*10+row;
  game.board[idx]=color;game.log.push({col,row,color});fallingCell=idx;
  return {idx,row,col,color};
}
function finishIfNeeded(move) {
  const win=winningLine(game.board,move.col,move.row,move.color);
  if(win.length){hideToast();game.stage='ended';game.winner=move.color;game.winCells=win;return true;}
  if(game.log.length===game.capacity){hideToast();game.stage='ended';game.winner=0;return true;}
  return false;
}
function clearDrop() {
  if(fallingCell>=0)cells[fallingCell]?.disc.classList.remove('drop');fallingCell=-1;
}
function safe(fn) {return (...args)=>Promise.resolve(fn(...args)).catch(handleError);}
function handleError(error) {
  if(error instanceof Cancelled)return;
  console.error(error);
  toast('探索を続行できませんでした。「新しい対局」から再開してください。');
  $('engine-status').textContent='探索エラー';
  $('engine-detail').textContent='新しい対局でエンジンを再起動できます。';
}
function hideToast() {clearTimeout(toastTimer);$('toast').hidden=true;}
function toast(text) {
  clearTimeout(toastTimer);$('toast').textContent=text;$('toast').hidden=false;
  toastTimer=setTimeout(()=>{$('toast').hidden=true;},4300);
}

/* Worker is an optimization, not a requirement for playing.
 * Wait for its ready handshake, then automatically recover the SAME position
 * with a yielding main-thread engine if creation, startup or search fails. */
function recordEngineFailure(error) {
  const message=String(error?.message||error||'Engine unavailable').slice(0,500);
  diagnostics.lastError=message;
  diagnostics.events.push(message);if(diagnostics.events.length>8)diagnostics.events.shift();
}
function paintEngineBadge() {
  $('engine-badge-text').textContent=engineKind==='wasm'?'LOCAL ENGINE':'JS COMPAT MODE';
  $('engine-badge-text').title='GRAVITY FOUR v1.4.0 · '+(useMainEngine?'プレビュー対応・分割探索':'Worker探索');
  const label=engineKind==='wasm'
    ?(useMainEngine?'WebAssembly · プレビュー対応':'WebAssembly · ブラウザ内で探索')
    :(useMainEngine?'JavaScript · 強化版・プレビュー対応':'JavaScript · 強化版で探索');
  $('engine-about-button').querySelector('span').innerHTML='<span class="live-dot"></span> '+label;
}
function disposeWorker() {
  clearTimeout(workerReadyTimer);workerReadyTimer=null;
  if(worker){worker.terminate();worker=null;}
  if(workerURL){URL.revokeObjectURL(workerURL);workerURL=null;}
  workerReady=false;
}
function ensureMainEngine() {
  if(!mainEngine)mainEngine=createMainThreadEngine();
  return mainEngine;
}
function activateMainEngine(error) {
  if(error)recordEngineFailure(error);
  if(!useMainEngine)diagnostics.recoveries++;
  useMainEngine=true;disposeWorker();clearTimeout(searchWatchdog);searchWatchdog=null;
  const job=activeJob;
  if(job){job.started=false;job.recovering=true;currentStats=null;busyStarted=performance.now();}
  const engine=ensureMainEngine();
  engine.ready().then(()=>{
    engineKind=engine.getInfo().kind;paintEngineBadge();
    dispatchActiveJob();
  }).catch(error=>{if(activeJob)failJob(activeJob,error);});
}
function ensureWorker() {
  if(useMainEngine){activateMainEngine();return;}
  if(worker)return;
  try {
    const source=$('worker-source')?.textContent;
    if(typeof Worker!=='function'||!source?.trim())throw new Error('Worker unavailable in this preview');
    workerURL=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));
    worker=new Worker(workerURL,{name:'Gravity Four search engine'});
    const thisWorker=worker;
    workerReadyTimer=setTimeout(()=>{
      if(worker===thisWorker&&!workerReady)activateMainEngine(new Error('Worker ready handshake timed out'));
    },2000);
    worker.onmessage=({data})=>{
      if(worker!==thisWorker)return;
      if(data.type==='ready') {
        workerReady=true;clearTimeout(workerReadyTimer);workerReadyTimer=null;
        engineKind=data.engine==='js'?'js':'wasm';paintEngineBadge();
        if(workerURL){URL.revokeObjectURL(workerURL);workerURL=null;}
        dispatchActiveJob();return;
      }
      const job=activeJob;
      if(!job||job.id!==data.id||job.session!==session||job.transport!=='worker')return;
      if(data.type==='progress')reportJobProgress(job,data);
      else if(data.type==='proofs')job.onProofBatch?.(data.proofs);
      else if(data.type==='error')activateMainEngine(new Error(data.message||'Worker search failed'));
      else if(data.type==='result') {
        try{validateResult(job,data);completeJob(job,data);}
        catch(error){activateMainEngine(error);}
      }
    };
    worker.onerror=event=>{
      event.preventDefault?.();
      if(worker===thisWorker)activateMainEngine(new Error(event.message||'Worker blocked or failed to initialize'));
    };
    worker.onmessageerror=()=>{
      if(worker===thisWorker)activateMainEngine(new Error('Worker message could not be read'));
    };
  } catch(error) {activateMainEngine(error);}
}
function validJob(job) {return activeJob===job&&job.session===session&&!job.cancelled;}
function validateResult(job,result) {
  if(!Number.isFinite(result.score))throw new Error('Invalid engine score');
  if(job.mode==='opening') {
    if(!Array.isArray(result.opening)||result.opening.length!==3||result.opening.some(c=>!Number.isInteger(c)||c<0||c>=job.size))throw new Error('Invalid engine opening');
  } else if(!Number.isInteger(result.best)||result.best<0||result.best>=job.size||columnHeight(job.board,result.best,job.size)>=job.size)throw new Error('AI returned an illegal move');
}
function reportJobProgress(job,data) {
  if(!validJob(job))return;
  currentStats={...data,mode:job.mode,turn:job.turn};
  if(job.mode==='position'){positionEditor.progress(currentStats);return;}
  paintAnalysis();paintEngineStatus();
}
function completeJob(job,data) {
  if(!validJob(job))return;
  clearTimeout(searchWatchdog);searchWatchdog=null;activeJob=null;busy=false;busyMode=null;
  clearInterval(busyTimer);busyTimer=null;$('thinking-progress').hidden=true;
  engineKind=data.engine==='js'?'js':'wasm';paintEngineBadge();
  currentStats={...data,mode:job.mode,turn:job.turn};
  job.resolve({...data,turn:job.turn});
}
function failJob(job,error) {
  if(!validJob(job))return;
  clearTimeout(searchWatchdog);searchWatchdog=null;activeJob=null;busy=false;busyMode=null;
  clearInterval(busyTimer);busyTimer=null;$('thinking-progress').hidden=true;
  recordEngineFailure(error);job.reject(error);
}
function dispatchActiveJob() {
  const job=activeJob;
  if(!job||!validJob(job)||job.started)return;
  if(useMainEngine) {
    job.started=true;job.transport='main';job.recovering=false;
    const engine=ensureMainEngine();
    const options={size:job.size,cancelled:()=>!validJob(job),progress:data=>reportJobProgress(job,data),resumable:job.resumable,resume:job.resume,provenPositions:job.provenPositions,proofBatch:job.onProofBatch,fresh:job.fresh};
    const run=job.mode==='opening'
      ?engine.opening(job.budget,options)
      :engine.analyze(job.board,job.turn,job.budget,job.maxDepth,options);
    run.then(data=>{
      if(!validJob(job))return;
      validateResult(job,data);completeJob(job,data);
    }).catch(error=>{
      if(!validJob(job)||error.name==='AbortError')return;
      if(!job.forceJs) {
        job.forceJs=true;job.started=false;engine.forceJavaScript(error);engineKind='js';
        recordEngineFailure(error);paintEngineBadge();dispatchActiveJob();
      } else failJob(job,error);
    });
  } else if(worker&&workerReady) {
    job.started=true;job.transport='worker';
    // A worker that loads but never responds must not strand the swap phase.
    searchWatchdog=setTimeout(()=>{
      if(validJob(job)&&job.transport==='worker')activateMainEngine(new Error('Worker search response timed out'));
    },job.budget+3000);
    try{worker.postMessage({id:job.id,mode:job.mode,board:job.board,turn:job.turn,budget:job.budget,size:job.size,maxDepth:job.maxDepth,resumable:job.resumable,resume:job.resume,provenPositions:job.provenPositions,fresh:job.fresh});}
    catch(error){activateMainEngine(error);}
  }
}
function cancelWork() {
  clearTimeout(searchWatchdog);searchWatchdog=null;
  if(activeJob) {
    const old=activeJob;activeJob=null;old.cancelled=true;
    if(old.transport==='worker')disposeWorker();
    old.reject(new Cancelled('New position'));
  }
  busy=false;busyMode=null;clearInterval(busyTimer);busyTimer=null;currentStats=null;
  $('thinking-progress').hidden=true;clearDrop();animating=false;
}
function runSearch(mode,board,turn,budget,searchOptions={}) {
  busy=true;busyMode=mode;busyStarted=performance.now();busyBudget=budget;currentStats=null;
  render();$('thinking-progress').hidden=false;$('progress-fill').style.width='0%';
  busyTimer=setInterval(()=>{
    const elapsed=performance.now()-busyStarted;
    $('metric-time').innerHTML=(elapsed/1000).toFixed(1)+'<small>秒</small>';
    $('progress-fill').style.width=Math.min(100,elapsed/busyBudget*100)+'%';
  },80);
  return new Promise((resolve,reject)=>{
    const id=++jobCounter;
    activeJob={id,resolve,reject,session,mode,turn,board:Array.from(board),size:searchOptions.size||game.size,maxDepth:searchOptions.maxDepth||100,budget,resumable:!!searchOptions.resumable,resume:searchOptions.resume,provenPositions:searchOptions.provenPositions,onProofBatch:searchOptions.onProofBatch,fresh:!!searchOptions.fresh,started:false,cancelled:false};
    ensureWorker();dispatchActiveJob();
  });
}

async function selectColumn(col) {
  if(!humanCanPlay())return;
  if(!Number.isInteger(col)||col<0||col>=game.size)return;
  if(game.heights[col]>=gravityHeight(game.size)){toast('この列はいっぱいです。ほかの列を選んでください。');return;}
  hideToast();const token=session;saveDecision();hintCol=-1;selectedCol=-1;animating=true;
  const opening=game.stage==='opening', color=opening?[1,2,1][game.openingStep]:game.turn;
  const move=placePiece(col,color);
  if(opening){game.openingStep++;game.turn=game.openingStep<3?[1,2,1][game.openingStep]:2;}
  else {game.turn=3-color;finishIfNeeded(move);}
  render(move.idx);playDrop(color);
  await wait(400);if(token!==session)return;
  clearDrop();animating=false;
  if(game.stage==='ended'){render();playFinish();return;}
  if(opening&&game.openingStep===3){game.stage='swap';render();await aiChooseColor(token);}
  else if(!opening){render();await driveAI(token);}
  else render();
}
async function aiChooseColor(token) {
  if(token!==session||game.stage!=='swap'||game.opener!=='human')return;
  const result=await runSearch('swap',game.board,2,LEVELS[difficulty].swap);
  if(token!==session)return;
  const swap=result.score<0;
  game.swapped=swap;game.humanColor=swap?2:1;game.turn=2;game.stage='playing';
  lastAnalysis={...result,mode:'swap',swapTaken:swap};currentStats=null;
  toast(swap?'AIが先後を交換。あなたはシアン（後手）です。':'AIは交換せず後手に。あなたはオレンジ（先手）です。');
  render();await driveAI(token);
}
async function driveAI(token) {
  if(matchType==='local'||token!==session||game.stage!=='playing'||game.turn===game.humanColor||busy)return;
  const color=game.turn;
  const result=await runSearch('play',game.board,color,LEVELS[difficulty].budget);
  if(token!==session)return;
  if(result.best<0||result.best>=game.size||game.heights[result.best]>=gravityHeight(game.size))throw new Error('AI returned an illegal move');
  lastAnalysis={...result,mode:'play'};currentStats=null;animating=true;selectedCol=-1;
  const move=placePiece(result.best,color);game.turn=3-color;finishIfNeeded(move);
  render(move.idx);playDrop(color);
  await wait(400);if(token!==session)return;
  clearDrop();animating=false;render();
  if(game.stage==='ended')playFinish();
}
async function aiOpen(token) {
  const result=await runSearch('opening',game.board,2,LEVELS[difficulty].opening);
  if(token!==session)return;
  lastAnalysis={...result,mode:'opening'};currentStats=null;
  for(let step=0;step<3;step++) {
    if(token!==session)return;
    animating=true;
    const color=[1,2,1][step],move=placePiece(result.opening[step],color);
    game.openingStep=step+1;game.turn=step<2?[1,2,1][step+1]:2;
    render(move.idx);playDrop(color);
    await wait(480);if(token!==session)return;
    clearDrop();animating=false;
  }
  game.stage='swap';render();offerSwapPrompt();
}
async function chooseColor(take) {
  if(game.stage!=='swap'||game.opener!=='ai'||busy||animating)return;
  const token=session;saveDecision();
  game.swapped=take;game.humanColor=take?1:2;game.turn=2;game.stage='playing';
  if($('swap-dialog').open)$('swap-dialog').close();
  toast(take?'先後を交換しました。あなたはオレンジ（先手）です。':'交換せず後手を選択。あなたはシアンで、次の一手を。');
  render();await driveAI(token);
}
async function requestHint() {
  if(!humanCanPlay()||game.stage!=='playing')return;
  hideToast();const token=session;
  const result=await runSearch('hint',game.board,game.humanColor,LEVELS[difficulty].budget);
  if(token!==session)return;
  if(result.best<0||game.heights[result.best]>=gravityHeight(game.size))return;
  hintCol=result.best;selectedCol=result.best;lastAnalysis={...result,mode:'hint'};currentStats=null;
  render();toast('ヒント：第'+(result.best+1)+'列。'+reasonText(result.reason));
}
function undo() {
  if(!decisions.length)return;
  session++;cancelWork();
  for(const dialog of document.querySelectorAll('dialog[open]'))dialog.close();
  const previous=decisions.pop();game=previous.game;lastAnalysis=previous.analysis;
  hintCol=-1;selectedCol=-1;swapPromptOffered=false;
  render();ensureWorker();toast('あなたの前の選択まで戻しました。');
  if(game.stage==='swap'&&game.opener==='ai')offerSwapPrompt();
}
function newGame(opener='human',level=difficulty,size=boardSize,type=matchType) {
  matchType=type==='local'?'local':'ai';
  if(matchType==='local')opener='human';
  if(uiMode!=='match')setUIMode('match');
  hideToast();
  if(!['human','ai'].includes(opener))opener='human';
  session++;cancelWork();
  for(const dialog of document.querySelectorAll('dialog[open]'))dialog.close();
  difficulty=LEVELS[level]?level:'max';
  boardSize=GRAVITY_BOARD_SIZES.includes(Number(size))?Number(size):boardSize;
  game=makeEmptyGame(opener,boardSize);if(matchType==='local'){game.stage='playing';game.humanColor=1;}decisions=[];lastAnalysis=null;currentStats=null;
  selectedCol=-1;hintCol=-1;swapPromptOffered=false;
  storePreference();buildBoard();render();ensureWorker();
  if(opener==='ai')safe(aiOpen)(session);
}
function setDifficulty(level) {
  if(!LEVELS[level])return;
  difficulty=level;storePreference();paintDifficulty();paintRoles();
  if(busy)toast('「'+LEVELS[level].label+'」モードは次の思考から反映します。');
}
function storePreference() {try{localStorage.setItem('gravity-four-level-v2',difficulty);localStorage.setItem('gravity-four-size',String(boardSize));}catch{}}

/* Rendering is kept separate from search. No board repaint on every node. */
function buildBoard() {
  const size=game.size;
  cells.length=100;cells.fill(null);columnButtons.length=0;
  $('board-matrix').replaceChildren();$('column-controls').replaceChildren();
  $('board-area').style.setProperty('--board-size',size);
  $('board-area').setAttribute('aria-label',size+'列'+gravityHeight(size)+'行のコネクト4盤。列を選んでコマを落とします。');
  $('hero-board-size').innerHTML=gravityHeight(size)+'<small>×</small>'+size;
  $('hero-description').textContent='重力がつくる、'+gravityDimensions(size)+'の読み合い。探索型AIとの真剣勝負。';
  $('board-engraving-size').textContent=gravityHeight(size)+' × '+size;
  $('move-capacity').textContent='/ '+game.capacity;
  $('rules-board-size').textContent=gravityDimensions(size);
  document.title='GRAVITY FOUR — '+gravityDimensions(size)+' コネクト4';
  for(let row=gravityHeight(size)-1;row>=0;row--)for(let col=0;col<size;col++) {
    const hole=document.createElement('div');hole.className='hole';
    const disc=document.createElement('span');disc.className='disc';hole.append(disc);
    $('board-matrix').append(hole);cells[col*10+row]={hole,disc};
  }
  for(let col=0;col<game.size;col++) {
    const button=document.createElement('button');button.className='column-hit';button.dataset.col=col;
    button.innerHTML='<span class="col-number">'+String(col+1).padStart(2,'0')+'</span><span class="column-track"></span>';
    button.addEventListener('click',safe(()=>selectColumn(col)));
    button.addEventListener('pointerenter',()=>{if(humanCanPlay()){selectedCol=col;paintBoard();paintPrompt();}});
    button.addEventListener('focus',()=>{if(humanCanPlay()){selectedCol=col;paintBoard();paintPrompt();}});
    $('column-controls').append(button);columnButtons.push(button);
  }
}
function paintBoard(dropIdx=-1) {
  const canPlay=humanCanPlay(), color=inputColor(), preview=COLOR[color];
  $('board-area').style.setProperty('--preview',preview.hex);
  $('board-area').style.setProperty('--preview-rgb',preview.rgb);
  const last=game.log.at(-1),lastIdx=last?last.col*10+last.row:-1;
  const ghostIdx=canPlay&&selectedCol>=0&&game.heights[selectedCol]<gravityHeight(game.size)?selectedCol*10+game.heights[selectedCol]:-1;
  const hintIdx=hintCol>=0&&game.heights[hintCol]<gravityHeight(game.size)?hintCol*10+game.heights[hintCol]:-1;
  for(let i=0;i<100;i++) {
    if(!cells[i])continue;
    const piece=game.board[i];
    cells[i].hole.className='hole'+(piece?' p'+piece:'')+(i===lastIdx?' last':'')
      +(game.winCells.includes(i)?' winning':'')+(i===ghostIdx?' ghost':'')+(i===hintIdx?' hint':'');
  }
  for(let col=0;col<game.size;col++) {
    const button=columnButtons[col],full=game.heights[col]>=gravityHeight(game.size);
    button.disabled=!canPlay||full;
    button.className='column-hit'+(full?' full':'')+(canPlay&&selectedCol===col?' selected':'')+(hintCol===col?' hinted':'');
    button.querySelector('.col-number').textContent=full?'×':String(col+1).padStart(2,'0');
    const pieces=Array.from({length:game.heights[col]},(_,r)=>COLOR[game.board[col*10+r]].name).join('、');
    button.setAttribute('aria-label',(col+1)+'列目。'+(pieces?'下から '+pieces+'。':'')+(full?'満杯です。':'空き'+(gravityHeight(game.size)-game.heights[col])+'マス。'+preview.name+'のコマを落とす。'));
  }
  if(dropIdx>=0) {
    const row=dropIdx%10, hole=cells[dropIdx].hole;
    const step=hole.getBoundingClientRect().height+parseFloat(getComputedStyle($('board-matrix')).rowGap);
    cells[dropIdx].disc.style.setProperty('--drop-y',-((gravityHeight(game.size)-row)*step)+'px');
    cells[dropIdx].disc.classList.remove('drop');void cells[dropIdx].disc.offsetWidth;
    cells[dropIdx].disc.classList.add('drop');
  }
}
function paintRoles() {
  const hc=game.humanColor,ac=3-hc;
  $('human-card').style.setProperty('--player-color',COLOR[hc].hex);
  $('ai-card').style.setProperty('--player-color',COLOR[ac].hex);
  $('human-disc').className='player-disc p'+hc;$('ai-disc').className='player-disc p'+ac;
  $('human-role').textContent=COLOR[hc].short;$('ai-role').textContent=COLOR[ac].short;
  const opening=game.stage==='opening';
  const humanActive=opening?game.opener==='human':game.stage==='playing'&&game.turn===hc;
  const aiActive=opening?game.opener==='ai':(game.stage==='swap'&&game.opener==='human')||(game.stage==='playing'&&game.turn===ac);
  $('human-card').classList.toggle('active',humanActive);$('ai-card').classList.toggle('active',aiActive);
  $('human-turn').textContent=opening&&humanActive?'OPENING':humanActive?'YOUR TURN':'YOU';
  $('ai-turn').textContent=busy&&busyMode!=='hint'?'THINKING':LEVELS[difficulty].code;
  $('move-count').textContent=String(game.log.length).padStart(2,'0');
}
function phaseMessage() {
  if(matchType==='local'){const name=game.turn===1?'プレイヤー1':'プレイヤー2';return game.stage==='ended'?[game.winner===0?'引き分け':('プレイヤー'+game.winner+'の勝ち！'),'',game.winner||1]:[name+'の番','',game.turn];}
  if(busy) {
    if(busyMode==='opening')return ['AIがオープニングを設計中','交換後の形勢を比較し、3手の配置を探しています',1];
    if(busyMode==='swap')return ['AIが先手・後手を選択中','この盤面を評価して、交換するか判断しています',2];
    if(busyMode==='hint')return ['あなたのヒントを探索中','現在の局面で、あなたの最善候補を読みます',game.humanColor];
    return ['AIが思考中','最大約'+(busyBudget/1000)+'秒 · 次の勝ち筋を探索しています',game.turn];
  }
  if(game.stage==='opening') {
    if(game.opener==='ai')return ['AIが3手を配置中','このあと、あなたが先手・後手を選べます',game.turn];
    const step=Math.min(game.openingStep,2),color=[1,2,1][step];
    return ['あなたが3手を配置',''+(step+1)+'手目：'+(color===2?'相手のシアンも、あなたが配置します':'オレンジを置く列を選んでください'),color];
  }
  if(game.stage==='swap')return game.opener==='ai'
    ?['先手・後手を選んでください','交換するか選ぶと、後手（シアン）から再開します',2]
    :['開局が完成しました','AIが交換するか、これから判断します',2];
  if(game.stage==='ended')return [game.winner===0?'引き分けです':game.winner===game.humanColor?'あなたの勝ち！':'AIの勝ち',game.winner===0?game.capacity+'マスが埋まりました。次の対局に挑みましょう。':'4つのコマが一直線につながりました。',game.winner||1];
  if(game.turn===game.humanColor)return ['あなたの番です',hintCol>=0?'ヒント：第'+(hintCol+1)+'列をハイライトしています。':COLOR[game.humanColor].name+'のコマを落とす列を選んでください',game.humanColor];
  return ['AIの番です','次の一手を準備しています',game.turn];
}
function paintTurn() {
  const [title,detail,color]=phaseMessage();
  if($('turn-title').textContent!==title)$('turn-title').textContent=title;
  $('turn-detail').textContent=detail;
  $('turn-orb').className='turn-orb p'+color+(busy?' thinking':'');
  paintPrompt();
}
function paintPrompt() {
  let text;
  if(game.stage==='ended')text='つながった4つを、チェックしよう';
  else if(busy)text=busyMode==='hint'?'あなたの候補手を探索しています':'AIの探索が終わるまでお待ちください';
  else if(game.stage==='swap')text='色の担当を選んで、対局を再開';
  else if(humanCanPlay()&&selectedCol>=0&&game.heights[selectedCol]<gravityHeight(game.size))text='第'+(selectedCol+1)+'列へ、'+COLOR[inputColor()].name+'を落とす';
  else if(game.stage==='opening')text='OPENING '+String(Math.min(game.openingStep+1,3)).padStart(2,'0')+' / 03 · 3手を配置';
  else text='列を選んで、コマを落とす';
  $('board-prompt').innerHTML='<span class="tiny-dot"></span> '+text;
}
function paintDifficulty() {
  $('strength-badge').textContent=LEVELS[difficulty].code;
  document.querySelectorAll('[data-difficulty]').forEach(button=>{
    const on=button.dataset.difficulty===difficulty;button.classList.toggle('selected',on);button.setAttribute('aria-pressed',String(on));
  });
}
function reasonText(reason) {
  return ({1:'4つを完成させる、勝利の一手です。',2:'他の列では相手が次に勝つため、唯一の受けを即決しました。',6:'残る選択肢がこの列だけのため、即決しました。勝利そのものの証明ではありません。',
    3:'防ぎきれない複数の脅威を検出しました。',5:'探索内で強制的な勝ち筋を検出しました。'})[reason]||'中央の支配と、実現可能な脅威を評価。';
}
function paintEngineStatus() {
  $('thinking-box').classList.toggle('busy',busy);
  let title,detail;
  if(busy) {
    if(busyMode==='opening'){title='3手の配置を比較しています';detail=currentStats?.note||'交換されても戦える開局を探索。';}
    else if(busyMode==='swap'){title='先手・後手の形勢を評価中';detail='有利と評価した色をAIが選びます。';}
    else if(busyMode==='hint'){title='あなたの候補手を探索中';detail='完了した探索からヒントを選びます。';}
    else {title='AIが次の一手を探索中';detail=currentStats?.note|| (currentStats?.depth?'深さ '+currentStats.depth+' 手の探索が完了。さらに先へ。':'反復深化で、時間の限り先を読みます。');}
  } else if(game.stage==='ended'){title='対局が終了しました';detail='新しい対局で、もう一度挑もう。';}
  else if(lastAnalysis) {
    if(lastAnalysis.mode==='opening'){title='3手の配置を決定しました';detail='次は、あなたが先手・後手を選択。';}
    else if(lastAnalysis.mode==='swap'){title=lastAnalysis.swapTaken?'AIが先後を交換しました':'AIは後手を選びました';detail='盤面はそのまま、後手から再開。';}
    else {title=(lastAnalysis.mode==='hint'?'ヒント：':'AIの選択：')+'第'+String(lastAnalysis.best+1).padStart(2,'0')+'列';detail=reasonText(lastAnalysis.reason);}
  } else {title='あなたの一手を待っています';detail=game.stage==='opening'?'まずは3手のオープニングを。':'重力と、4つのつながりを考えよう。';}
  $('engine-status').textContent=title;$('engine-detail').textContent=detail;
}
function formatNodes(nodes) {
  if(nodes==null)return '—';
  if(nodes<1000)return String(nodes);
  if(nodes<1000000)return (nodes/1000).toFixed(nodes<100000?1:0)+'k';
  return (nodes/1000000).toFixed(2)+'M';
}
function paintAnalysis() {
  const stats=busy&&currentStats?currentStats:lastAnalysis;
  $('metric-depth').innerHTML=(stats?.depth||'—')+'<small>手</small>';
  $('metric-nodes').textContent=formatNodes(stats?.nodes);
  $('metric-nodes').title=stats?.nodes!=null?stats.nodes.toLocaleString('ja-JP')+' 局面':'';
  if(!busy)$('metric-time').innerHTML=(stats?.elapsed!=null?(stats.elapsed/1000).toFixed(stats.elapsed<1000?2:1):'—')+'<small>秒</small>';
  let orangeScore=0,label='まだ互角';
  if(game.stage==='opening'||game.stage==='swap')label=game.log.length?'色の選択前':'まだ互角';
  else if(stats?.score!=null) {
    orangeScore=stats.turn===1?stats.score:-stats.score;
    const humanScore=game.humanColor===1?orangeScore:-orangeScore;
    if(Math.abs(humanScore)>99888)label=humanScore>0?'あなたに勝ち筋':'AIに勝ち筋';
    else if(Math.abs(humanScore)<35)label='拮抗しています';
    else if(Math.abs(humanScore)<160)label=humanScore>0?'ややあなた寄り':'ややAI寄り';
    else label=humanScore>0?'あなた優勢':'AI優勢';
  }
  if(stats?.forcedMove&&game.stage!=='ended'){orangeScore=0;label='唯一の手 · 形勢は未評価';}
  if(game.stage==='ended') {
    orangeScore=game.winner===0?0:game.winner===1?10000:-10000;
    label=game.winner===0?'引き分け':game.winner===game.humanColor?'あなたの勝利':'AIの勝利';
  }
  const share=50+44*Math.tanh(orangeScore/230);
  $('eval-orange').style.width=share+'%';$('eval-pointer').style.left=share+'%';$('eval-label').textContent=label;
  $('eval-left').textContent=game.humanColor===1?'あなた':'AI';$('eval-right').textContent=game.humanColor===2?'あなた':'AI';
  const line=$('pv-line');line.replaceChildren();
  if(stats?.pv?.length&&stats.mode!=='opening') {
    $('best-move-label').textContent='COL '+String(stats.best+1).padStart(2,'0');
    stats.pv.slice(0,7).forEach((col,i)=>{
      if(i){const arrow=document.createElement('span');arrow.className='pv-arrow';arrow.textContent='→';line.append(arrow);}
      const chip=document.createElement('span');chip.className='pv-chip p'+(i%2?3-stats.turn:stats.turn);
      chip.textContent=col+1;chip.title=(i+1)+'手先：第'+(col+1)+'列';line.append(chip);
    });
    line.setAttribute('aria-label','参考の読み筋：'+stats.pv.map(c=>c+1).join('、'));
  } else {
    $('best-move-label').textContent='—';
    const empty=document.createElement('span');empty.className='pv-empty';
    empty.textContent=stats?.mode==='opening'?'開局の3手を比較・評価しました':'AIの探索後に表示されます';line.append(empty);
    line.removeAttribute('aria-label');
  }
}
function paintOpening() {
  const isOpening=game.stage==='opening',isSwap=game.stage==='swap';
  $('phase-badge').textContent=isOpening?'開局':isSwap?'色の選択':game.stage==='ended'?'終局':'通常対局';
  let title,description,note;
  if(isOpening) {
    title='最初の3手が、勝負のはじまり。';
    description=game.opener==='human'?'あなたが両方の色を配置。そのあとAIが先手・後手を選びます。':'AIが両方の色を配置。そのあとあなたが先手・後手を選びます。';
    note='交換後も、置いたコマはそのまま。';
  } else if(isSwap) {
    title=game.opener==='ai'?'どちらの色で、戦いますか？':'AIが、色を選んでいます。';
    description=game.opener==='ai'?'交換すればあなたは先手。交換しなければ、あなたが次に指す後手です。':'盤面の形勢を探索し、AIが交換するかを判断します。';
    note='次の手は必ず後手（シアン）の番。';
  } else {
    title=game.swapped?'先後を交換して、対局開始。':'交換せず、そのまま対局。';
    description='あなたは'+COLOR[game.humanColor].name+'（'+COLOR[game.humanColor].short+'）。通常対局では交互にコマを置きます。';
    note=game.swapped?'色の担当だけを交換しました。':'3手のあと、後手から再開しました。';
  }
  $('opening-title').textContent=title;$('opening-description').textContent=description;
  document.querySelectorAll('.step').forEach(step=>{
    const n=Number(step.dataset.step),entry=game.log[n];
    step.classList.toggle('active',isOpening&&game.openingStep===n);
    step.classList.toggle('completed',game.openingStep>n);
    step.querySelector('small').textContent=entry?'第'+(entry.col+1)+'列':game.opener==='human'?'あなたが置く':'AIが置く';
  });
  $('swap-inline').hidden=!(isSwap&&game.opener==='ai'&&!busy&&!animating);
  $('opening-note').innerHTML='<svg><use href="#i-help"/></svg><span>'+note+'</span>';
}
function paintActions() {
  $('undo-button').disabled=decisions.length===0;
  $('hint-button').disabled=!(humanCanPlay()&&game.stage==='playing');
  $('result-banner').hidden=game.stage!=='ended';
  if(game.stage==='ended') {
    const won=game.winner===game.humanColor,draw=game.winner===0;
    $('result-banner').classList.toggle('loss',!won);
    $('result-eyebrow').textContent=draw?'DRAW':won?'YOU WIN':'AI WINS';
    $('result-title').textContent=draw?game.capacity+'マスの読み合いは、引き分け。':won?'AIの読みを、超えました。':'もう一局、挑もう。';
    $('result-description').textContent=draw?'勝ち筋を譲らない、見事な対局でした。':won?'あなたの4つが、一直線につながりました。':'次は、別の勝ち筋を探してみよう。';
  }
}
function render(dropIdx=-1) {
  paintModeSwitch();
  paintBoard(dropIdx);paintRoles();paintTurn();paintDifficulty();paintEngineStatus();paintAnalysis();paintOpening();paintActions();paintCleanUI();
}

function paintCleanUI(){
  document.body.dataset.matchType=matchType;document.body.dataset.stage=game.stage;
  $('player-one-name').textContent=matchType==='local'?'プレイヤー1':'あなた';
  $('player-two-name').textContent=matchType==='local'?'プレイヤー2':'AI';
  $('hint-button').hidden=matchType==='local';
  document.querySelectorAll('[data-match-type]').forEach(b=>{const on=b.dataset.matchType===matchType;b.classList.toggle('selected',on);b.setAttribute('aria-pressed',String(on));});
  if(matchType==='local'){
    $('human-turn').textContent=game.stage==='playing'&&game.turn===1?'手番':'';
    $('ai-turn').textContent=game.stage==='playing'&&game.turn===2?'手番':'';
    $('result-title').textContent=game.winner===0?'引き分け':'プレイヤー'+game.winner+'の勝ち！';
    $('result-eyebrow').textContent='GAME OVER';$('result-description').textContent='';
  }
}
function showDialog(id) {const dialog=$(id);if(!dialog.open)dialog.showModal();}
function offerSwapPrompt() {
  if(uiMode!=='match'||swapPromptOffered||game.stage!=='swap'||game.opener!=='ai')return;
  if(document.querySelector('dialog[open]'))return;
  swapPromptOffered=true;showDialog('swap-dialog');
}
function openSettings() {
  settingsMatchType=matchType;settingsStarter=game.opener;settingsDifficulty=difficulty;settingsSize=game.size;paintSettings();showDialog('settings-dialog');
}
function paintSettings() {
  document.querySelector('.starter-options').hidden=settingsMatchType==='local';document.querySelector('.settings-strength').hidden=settingsMatchType==='local';
  document.querySelectorAll('[data-setting-type]').forEach(b=>{const on=b.dataset.settingType===settingsMatchType;b.classList.toggle('selected',on);b.setAttribute('aria-pressed',String(on));});
  document.querySelectorAll('[data-board-size]').forEach(button=>{const on=Number(button.dataset.boardSize)===settingsSize;button.classList.toggle('selected',on);button.setAttribute('aria-pressed',String(on));});
  document.querySelectorAll('[data-starter]').forEach(button=>{
    const on=button.dataset.starter===settingsStarter;button.classList.toggle('selected',on);button.setAttribute('aria-pressed',String(on));
  });
  document.querySelectorAll('[data-setting-difficulty]').forEach(button=>{
    const on=button.dataset.settingDifficulty===settingsDifficulty;button.classList.toggle('selected',on);button.setAttribute('aria-pressed',String(on));
  });
}
function getRecord() {
  return clone({version:diagnostics.version,size:game.size,matchType,rule:matchType==='local'?'gravity-connect-four':'gravity-connect-four-3-move-swap',
    opener:game.opener,humanColor:game.humanColor,swapped:game.swapped,winner:game.winner,
    stage:game.stage,difficulty,budgetMs:LEVELS[difficulty].budget,
    engine:engineKind,transport:useMainEngine?'main':'worker',
    columns:game.log.map(move=>move.col+1),moves:game.log});
}
function showRecord() {
  const record=getRecord();
  const result=record.stage==='ended'?(record.winner===0?'引き分け':record.winner===record.humanColor?'人間の勝ち':'AIの勝ち'):'対局中';
  $('record-text').value=gravityDimensions(record.size)+' / '+(record.opener==='human'?'人間が開局':'AIが開局')+' / 交換：'+(record.swapped===null?'未選択':record.swapped?'あり':'なし')+'\n'
    +'人間：'+COLOR[record.humanColor].name+' / '+result+'\n'
    +'列順（1始まり）：'+(record.columns.join(', ')||'未着手')+'\n'
    +'AI：'+record.engine+' / '+LEVELS[difficulty].code+' / 上限'+record.budgetMs/1000+'秒 / v'+record.version+'\n\n'+JSON.stringify(record,null,2);
  showDialog('record-dialog');
}
async function copyRecord() {
  const text=$('record-text');
  try {await navigator.clipboard.writeText(text.value);toast('棋譜をコピーしました。');}
  catch {text.focus();text.select();toast('棋譜を選択しました。コピーして共有できます。');}
}
function paintModeSwitch(detail) {
  const currentSize=uiMode==='analysis'?(detail?.size||positionEditor?.getState().size||boardSize):(game?.size||boardSize);
  $('hero-board-size').innerHTML=gravityHeight(currentSize)+'<small>×</small>'+currentSize;
  $('hero-headline').innerHTML=uiMode==='analysis'?'局面を作って、<span>先を読む。</span>':'一手の先に、<span>勝ち筋を。</span>';
  $('hero-description').textContent=uiMode==='analysis'?gravityDimensions(currentSize)+'の編集盤。手番と深度を指定して、次の1手を探す。':'重力がつくる、'+gravityDimensions(currentSize)+'の読み合い。探索型AIとの真剣勝負。';
  $('rules-board-size').textContent=gravityDimensions(currentSize);
  document.title='GRAVITY FOUR — '+gravityDimensions(currentSize)+(uiMode==='analysis'?' 局面分析':' コネクト4');
  $('mode-match').classList.toggle('selected',uiMode==='match');$('mode-match').setAttribute('aria-pressed',String(uiMode==='match'));
  $('mode-editor').classList.toggle('selected',uiMode==='analysis');$('mode-editor').setAttribute('aria-pressed',String(uiMode==='analysis'));
  $('mode-editor').disabled=uiMode==='match'&&(busy||animating);
  $('mode-editor').title=uiMode==='match'&&(busy||animating)?'AIの思考・配置が終わってから切り替えられます。':'盤面を作成して次の1手を探索';
  document.querySelector('.mode-caption').textContent=uiMode==='analysis'?'編集盤は対局と別に保持します。':'作った盤面から、次の1手を読む。';
}
function setUIMode(mode) {
  if(!['match','analysis'].includes(mode))return false;
  if(mode===uiMode)return true;
  if(mode==='analysis'&&(busy||animating)){toast('AIの思考・配置が終わってから、局面分析へ切り替えられます。');return false;}
  if(uiMode==='analysis')positionEditor.deactivate();
  session++;cancelWork();hideToast();
  for(const dialog of document.querySelectorAll('dialog[open]'))dialog.close();
  uiMode=mode;$('match-view').hidden=mode!=='match';$('editor-view').hidden=mode!=='analysis';
  if(mode==='analysis')positionEditor.activate();
  render();
  if(mode==='match'&&game.stage==='swap'&&game.opener==='ai'){swapPromptOffered=false;offerSwapPrompt();}
  return true;
}
function initAudio() {
  if(!audioContext)audioContext=new (window.AudioContext||window.webkitAudioContext)();
  if(audioContext.state==='suspended')audioContext.resume();
}
function tone(freq,start,duration,volume=.08) {
  if(!soundEnabled||!audioContext)return;
  const oscillator=audioContext.createOscillator(),gain=audioContext.createGain();
  oscillator.type='sine';oscillator.frequency.setValueAtTime(freq,start);
  gain.gain.setValueAtTime(.0001,start);gain.gain.exponentialRampToValueAtTime(volume,start+.008);
  gain.gain.exponentialRampToValueAtTime(.0001,start+duration);
  oscillator.connect(gain);gain.connect(audioContext.destination);oscillator.start(start);oscillator.stop(start+duration+.01);
}
function playDrop(color) {
  if(!soundEnabled||!audioContext)return;
  const t=audioContext.currentTime;tone(color===1?400:500,t+.26,.12,.08);tone(150,t+.27,.08,.05);
}
function playFinish() {
  if(!soundEnabled||!audioContext)return;
  const t=audioContext.currentTime;
  (game.winner===game.humanColor?[523.25,659.25,783.99]:[392,329.63,261.63]).forEach((f,i)=>tone(f,t+.12*i,.22,.09));
}

document.querySelectorAll('[data-match-type]').forEach(b=>b.addEventListener('click',()=>{if(matchType===b.dataset.matchType)return;settingsMatchType=b.dataset.matchType;settingsStarter='human';settingsSize=game.size;settingsDifficulty=difficulty;paintSettings();showDialog('settings-dialog');}));
document.querySelectorAll('[data-setting-type]').forEach(b=>b.addEventListener('click',()=>{settingsMatchType=b.dataset.settingType;paintSettings();}));
$('mode-match').addEventListener('click',()=>setUIMode('match'));
$('mode-editor').addEventListener('click',()=>setUIMode('analysis'));
$('rules-button').addEventListener('click',()=>showDialog('rules-dialog'));
$('engine-about-button').addEventListener('click',()=>showDialog('engine-dialog'));
$('new-game-button').addEventListener('click',openSettings);
$('start-game-button').addEventListener('click',()=>newGame(settingsStarter,settingsDifficulty,settingsSize,settingsMatchType));
$('rematch-button').addEventListener('click',()=>newGame(game.opener,difficulty));
$('undo-button').addEventListener('click',undo);
$('hint-button').addEventListener('click',safe(requestHint));
$('record-button').addEventListener('click',showRecord);
$('record-copy-button').addEventListener('click',safe(copyRecord));
document.querySelectorAll('[data-difficulty]').forEach(button=>button.addEventListener('click',()=>setDifficulty(button.dataset.difficulty)));
document.querySelectorAll('[data-setting-difficulty]').forEach(button=>button.addEventListener('click',()=>{settingsDifficulty=button.dataset.settingDifficulty;paintSettings();}));
document.querySelectorAll('[data-board-size]').forEach(button=>button.addEventListener('click',()=>{settingsSize=Number(button.dataset.boardSize);paintSettings();}));
document.querySelectorAll('[data-starter]').forEach(button=>button.addEventListener('click',()=>{settingsStarter=button.dataset.starter;paintSettings();}));
document.querySelectorAll('[data-swap]').forEach(button=>button.addEventListener('click',safe(()=>chooseColor(button.dataset.swap==='take'))));
document.querySelectorAll('[data-close]').forEach(button=>button.addEventListener('click',()=>$(button.dataset.close).close()));
document.querySelectorAll('dialog').forEach(dialog=>{
  dialog.addEventListener('click',event=>{if(event.target===dialog){const rect=dialog.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)dialog.close();}});
  dialog.addEventListener('close',()=>{if(dialog.id!=='swap-dialog')setTimeout(offerSwapPrompt,0);});
});
$('sound-button').addEventListener('click',()=>{
  soundEnabled=!soundEnabled;
  if(soundEnabled){try{initAudio();tone(500,audioContext.currentTime,.12);}catch{soundEnabled=false;toast('このブラウザでは効果音を再生できません。');}}
  $('sound-icon').setAttribute('href',soundEnabled?'#i-sound':'#i-muted');
  $('sound-button').setAttribute('aria-pressed',String(soundEnabled));$('sound-button').setAttribute('aria-label',soundEnabled?'効果音をオフにする':'効果音をオンにする');
});
document.querySelector('.brand').addEventListener('click',event=>event.preventDefault());
document.addEventListener('keydown',event=>{
  if(document.querySelector('dialog[open]')||!humanCanPlay()||event.altKey||event.ctrlKey||event.metaKey)return;
  if(event.target.closest('input,textarea,select,[contenteditable=true]'))return;
  if(event.target.closest('button')&&!event.target.closest('.column-controls'))return;
  if(event.key==='ArrowLeft'||event.key==='ArrowRight') {
    event.preventDefault();const delta=event.key==='ArrowLeft'?-1:1;
    selectedCol=selectedCol<0?Math.floor((game.size-1)/2):(selectedCol+delta+game.size)%game.size;paintBoard();paintPrompt();
  } else if(event.key==='Enter'||event.key===' ') {
    event.preventDefault();safe(selectColumn)(selectedCol<0?Math.floor((game.size-1)/2):selectedCol);
  } else if(/^[0-9]$/.test(event.key)) {
    event.preventDefault();const col=event.key==='0'?9:Number(event.key)-1;if(col<game.size)safe(selectColumn)(col);
  }
});
positionEditor=createPositionEditor({
  getMatch:()=>clone({size:game.size,board:game.board,turn:game.turn}),
  search:async(board,turn,budget,maxDepth,size,resume,provenPositions,onProofBatch,opts={})=>{
    const result=await runSearch('position',board,turn,budget,{maxDepth,size,resumable:true,resume,provenPositions,onProofBatch,fresh:!!opts.fresh});
    currentStats=null;render();return result;
  },
  stop:()=>{session++;cancelWork();render();},onPaint:paintModeSwitch
});
/* A read-only state + rule API is useful for reproducible tests and integrations. */
window.GravityFour=Object.freeze({getState:()=>clone({...game,mode:uiMode,matchType,difficulty,busy,busyMode,hintCol,canPlay:humanCanPlay(),historyLength:decisions.length}),
  getDiagnostics:()=>clone({...diagnostics,size:uiMode==='analysis'?positionEditor.getState().size:game.size,transport:useMainEngine?'main':'worker',kind:engineKind,workerReady,main:mainEngine?.getInfo()||null}),
  newGame,selectColumn:safe(selectColumn),setDifficulty,getRecord,
  analysis:Object.freeze({enter:()=>setUIMode('analysis'),exit:()=>setUIMode('match'),getState:positionEditor.getState,
    getTabs:positionEditor.getTabs,addTab:positionEditor.addTab,switchTab:positionEditor.switchTab,closeTab:positionEditor.closeTab,renameTab:positionEditor.renameTab,playColumn:positionEditor.playColumn,research:positionEditor.research,fresh:positionEditor.fresh,
    setCell:positionEditor.setCell,setBrush:positionEditor.setBrush,setSize:positionEditor.setSize,setTurn:positionEditor.setTurn,
    setDepth:positionEditor.setDepth,setTimeLimit:positionEditor.setTimeLimit,setAutoPlay:positionEditor.setAutoPlay,clear:positionEditor.clear,compact:positionEditor.compact,
    undo:positionEditor.undo,redo:positionEditor.redo,loadPosition:positionEditor.loadPosition,copyMatch:positionEditor.copyMatch,
    search:positionEditor.search,stop:positionEditor.stop,applyBest:positionEditor.applyBest}),
  rules:Object.freeze({columnHeight,winningLine})});
$('board-area').addEventListener('pointerleave',()=>{selectedCol=-1;paintBoard();paintPrompt();});
newGame('human',difficulty,boardSize);
if(document.body.dataset.startMode==='analysis')setUIMode('analysis');
if(document.body.dataset.autoPlay==='true')positionEditor.setAutoPlay(true);
if(document.body.dataset.demo==='must-block') {
  const board=Array(100).fill(0);for(const i of [40,41,42])board[i]=2;for(const i of [0,20,80])board[i]=1;
  positionEditor.loadPosition(board,9,1);positionEditor.setDepth(40);positionEditor.setTimeLimit(30);positionEditor.setAutoPlay(true);
  setTimeout(()=>positionEditor.search(),0);
}

})();
