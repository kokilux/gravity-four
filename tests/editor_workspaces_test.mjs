import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../src/geometry.js',import.meta.url),'utf8')+'\n'+readFileSync(new URL('../src/editor.js',import.meta.url),'utf8')+'\nthis.createPositionEditor=createPositionEditor;';
const saved=new Map();
function harness(searchImpl,fetchImpl){
  const elements=new Map();
  class Element {
    constructor(){this.children=[];this.dataset={};this.style={setProperty(){}};this.classList={toggle(){}};this.attributes={};this.value='';this.hidden=false;}
    replaceChildren(...items){this.children=items;}
    append(...items){this.children.push(...items);}
    setAttribute(key,value){this.attributes[key]=value;}
    getAttribute(key){return this.attributes[key];}
    addEventListener(){}
    focus(){}
  }
  const document={getElementById(id){if(!elements.has(id))elements.set(id,new Element());return elements.get(id);},createElement(){return new Element();},querySelectorAll(){return [];}};
  const localStorage={getItem:key=>saved.get(key)||null,setItem:(key,value)=>saved.set(key,value)};
  const ctx={document,localStorage,performance,setInterval,clearInterval,setTimeout,console,fetch:fetchImpl,URLSearchParams};
  vm.createContext(ctx);vm.runInContext(source,ctx);
  let calls=0,stops=0;
  const editor=ctx.createPositionEditor({getMatch:()=>({size:9,board:Array(100).fill(0),turn:1}),
    search:(...args)=>{calls++;return searchImpl(...args);},stop:()=>{stops++;},onPaint(){}});
  editor.activate();return {editor,element:id=>document.getElementById(id),get calls(){return calls;},get stops(){return stops;}};
}
const result=(board,turn,budget,depth)=>({best:4,score:12,depth,elapsed:20,nodes:100,pv:[4],turn,proven:false});
{
  saved.clear();
  let weakRemote=false;
  const deep=harness((board,turn,budget,depth)=>({best:4,score:-99987,depth:13,elapsed:8000,nodes:5000,
    pv:[4],turn,proven:true,moveScores:[{column:4,score:-99987,depth:13,proven:true}]}),
  async url=>url.startsWith('/api/analysis?')&&weakRemote?
    {ok:true,json:async()=>({result:{best:2,score:9,depth:2,proven:false},requestedDepth:2,budget:1000})}:{ok:false});
  await deep.editor.search();
  assert.equal(deep.editor.getState().result.score,-99987);
  deep.editor.playColumn(2);weakRemote=true;
  deep.editor.undo();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(deep.editor.getState().result.score,-99987,'undo restores a displayed long solved result even when it is absent from the local validated cache');
  assert.equal(deep.element('editor-losing-moves').children.length,1);
  deep.editor.redo();deep.editor.undo();
  assert.equal(deep.editor.getState().result.score,-99987,'redo and undo preserve the analysis');
  deep.editor.deactivate();saved.clear();
}
{
  saved.clear();const remote=new Map();
  const fetchMarks=async (url,options)=>{
    if(!url.startsWith('/api/manual-moves'))return {ok:false};
    if(options?.method==='PUT'){
      const {column,mark}=JSON.parse(options.body);for(const c of [column,8-column]){
        if(mark)remote.set(c,mark);else remote.delete(c);
      }
      return {ok:true};
    }
    return {ok:true,json:async()=>({marks:[...remote].map(([column,mark])=>({column,mark}))})};
  };
  const marked=harness(result,fetchMarks);
  assert.equal(await marked.editor.markMove(3,'loss'),true);
  assert.equal(marked.element('editor-manual-list').children[5].children[2].attributes['aria-pressed'],'true',
    'symmetric counterpart is selected after marking');
  marked.editor.playColumn(2);marked.editor.undo();
  assert.equal(marked.element('editor-manual-list').children[3].children[2].attributes['aria-pressed'],'true',
    'undo immediately restores a manually marked position');
  marked.editor.deactivate();
  const reopened=harness(result,fetchMarks);
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(reopened.element('editor-manual-list').children[3].children[2].attributes['aria-pressed'],'true',
    'a second browser loads the manual label');
  assert.equal(await reopened.editor.markMove(5,'loss'),true,'pressing a selected label removes it');
  assert.equal(remote.size,0);
  assert.equal(await reopened.editor.markMove(9,'win'),false,'invalid columns cannot be recorded');
  saved.clear();
}
{
  const example=harness((board,turn,budget,depth)=>({...result(board,turn,budget,depth),moveScores:[
    {column:4,score:12,depth:3},{column:5,score:8,depth:3},{column:0,score:-99998,depth:2,proven:true}]}));
  await example.editor.search();
  assert.equal(example.element('editor-candidates').children.length,2,'multiple evaluated candidates are visible');
  assert.equal(example.element('editor-losing-moves').children.length,1,'proven losses have their own section');
  assert.equal(example.element('editor-losing-moves').children[0].children[1].textContent,'負け確');
}
saved.clear();
const first=harness(result),e=first.editor;
e.setDepth(4);e.setTimeLimit(5);
assert.equal((await e.search()).best,4);assert.equal(first.calls,1);
assert.equal((await e.search()).fromCache,true);assert.equal(first.calls,1,'same position reuses saved result');
assert.equal(first.element('editor-fresh').hidden,false,'a saved result exposes the clean rerun');
await e.fresh();assert.equal(first.calls,2,'clean rerun bypasses the cached result');
const firstId=e.getTabs()[0].id;
const secondId=e.addTab();assert.equal(e.getTabs().length,2);
e.playColumn(3);assert.equal(e.getState().board[30],1);assert.equal(e.getState().turn,2);
const branchId=e.addTab(true);assert.equal(e.getState().board[30],1);assert.equal(e.getState().turn,2,'duplicate keeps board and side to move');
e.playColumn(4);assert.equal(e.getState().board[40],2);
e.switchTab(secondId);assert.equal(e.getState().board[40],0,'branches remain independent');
e.closeTab(branchId);
e.switchTab(firstId);assert.equal(e.getState().board[30],0);assert.equal(e.getState().result.fromCache,true);
e.switchTab(secondId);e.undo();assert.equal(e.getState().board[30],0);assert.equal(e.getState().turn,1);
assert.equal((await e.search()).fromCache,true);assert.equal(first.calls,2,'shared cache spans tabs');
e.research(); // explicit refresh is started immediately
await new Promise(resolve=>setTimeout(resolve,0));assert.equal(first.calls,3,'explicit refresh bypasses cache');
e.renameTab('対局 A');e.deactivate();
const resumed=harness(result);assert.equal(resumed.editor.getTabs().length,2);assert.equal(resumed.editor.getTabs().find(t=>t.active).name,'対局 A');
assert.equal((await resumed.editor.search()).fromCache,true);assert.equal(resumed.calls,0,'result survives reload');
resumed.editor.closeTab(firstId);assert.equal(resumed.editor.getTabs().length,1);
assert.equal(resumed.editor.closeTab(secondId),false,'last tab cannot be closed');
const pending=[];
saved.clear();
const freshOptions=[];
const cleanHarness=harness((board,turn,budget,depth,size,resume,proofs,options)=>{
  freshOptions.push({resume,proofs,options});return result(board,turn,budget,depth);
});
await cleanHarness.editor.search();await cleanHarness.editor.fresh();
assert.equal(freshOptions.length,2);
assert.equal(freshOptions[1].resume,null);
assert.equal(freshOptions[1].proofs.length,0);
assert.equal(freshOptions[1].options.fresh,true,'clean rerun resets the engine state');
saved.clear();
const interrupted=harness(()=>new Promise(resolve=>pending.push(resolve)));
interrupted.editor.playColumn(2);
const task=interrupted.editor.search();assert.equal(interrupted.editor.getState().running,true);
const other=interrupted.editor.addTab();assert.equal(interrupted.stops,1,'switching stops a running search');
pending.shift()(result([],1,1000,4));assert.equal(await task,null,'late result cannot overwrite another tab');
assert.equal(interrupted.editor.getState().result,null);
interrupted.editor.switchTab(interrupted.editor.getTabs().find(t=>t.id!==other).id);
assert.equal(interrupted.editor.getState().board[20],1,'interrupted board is preserved');
console.log('PASS: tabs, move/undo isolation, shared search cache, refresh, reload persistence, cancellation isolation');
saved.clear();
const resumeCalls=[];
const continuing=harness((board,turn,budget,depth,size,resume)=>{
  resumeCalls.push(resume?.depth||0);
  return {best:4,score:12,depth,elapsed:20,nodes:100,pv:[4],turn,proven:false,
    checkpoint:{version:1,size,turn,rootLo:1,rootHi:2,depth,entries:[]}};
}).editor;
continuing.setDepth(3);await continuing.search();continuing.setDepth(5);await continuing.search();
assert.deepEqual(resumeCalls,[0,3],'deeper search receives the saved checkpoint');
saved.clear();
const mirroredCalls=[];
const mirrored=harness((board,turn,budget,depth,size,resume)=>{
  mirroredCalls.push({best:resume?.best});
  return {best:2,score:18,depth,elapsed:20,nodes:100,pv:[2,3],turn,proven:false,
    checkpoint:{version:1,size,turn,rootLo:10,rootHi:20,depth,entries:[[3,4,5,2,2,0]]}};
}).editor;
mirrored.playColumn(0);mirrored.setDepth(3);await mirrored.search();
mirrored.addTab();mirrored.playColumn(8);mirrored.setDepth(3);
assert.equal((await mirrored.search()).best,6,'a mirrored tab reads the opposite best column');
assert.equal(mirroredCalls.length,1,'the mirrored board does not repeat the search');
mirrored.setDepth(5);await mirrored.search();
assert.equal(mirroredCalls[1].best,6,'a deeper search resumes with the translated root move');
saved.clear();
const sibling=harness((board,turn,budget,depth)=>({best:1,score:8,depth,elapsed:20,nodes:80,pv:[1,2],turn,proven:false}));
for(let i=0;i<4;i++)sibling.editor.playColumn(4);
const symmetricTab=sibling.editor.getTabs().find(t=>t.active).id;sibling.editor.addTab(true);
sibling.editor.playColumn(3);await sibling.editor.search();
sibling.editor.switchTab(symmetricTab);sibling.editor.playColumn(5);
assert.equal((await sibling.editor.search()).best,7,'columns 4 and 6 after a symmetric center stack share the mirrored result');
assert.equal(sibling.calls,1,'equivalent sibling positions search only once');
saved.clear();
const proofInputs=[];
let verifiedChild=false;
const refutation=harness((board,turn,budget,depth,size,resume,proofs)=>{
  proofInputs.push({turn,proofs});
  return turn===2
    ?{best:4,score:99969,depth:24,elapsed:120000,nodes:500,pv:[4],turn,proven:true}
    :{best:proofs?.some(p=>p.turn===2&&p.outcome===1)?6:7,score:42,depth:24,elapsed:120000,nodes:500,pv:[7],turn,proven:false};
},async url=>url.startsWith('/api/proofs?')?{ok:true,json:async()=>({proofs:verifiedChild?[{size:9,turn:2,board:'0'.repeat(63)+'1'+'0'.repeat(17),outcome:1,best:4}]:[]})}:{ok:false}).editor;
await refutation.search();
refutation.playColumn(7);await refutation.search();
verifiedChild=true;refutation.undo();await new Promise(resolve=>setTimeout(resolve,0));
assert.equal(refutation.getState().result,null,'a proven winning child invalidates its losing parent recommendation');
const retried=await refutation.search();assert.equal(retried?.best,6,'refuted cached parent is searched again: '+JSON.stringify({calls:proofInputs.length,state:refutation.getState()}));
assert.equal(proofInputs.length,3,'parent result must not be silently reused');
assert.equal(proofInputs[2].proofs[0].board[7*9], '1','the winning child is passed into the new parent search');
console.log('PASS: a later proven child refutes the parent candidate and is reused during research');
saved.clear();
let remoteProof=false;
const remoteCalls=[];
const remote=harness((board,turn,budget,depth,size,resume,proofs)=>{
  remoteCalls.push(proofs.length);
  return {best:proofs.length?6:7,score:42,depth:24,elapsed:120000,nodes:500,pv:[7],turn,proven:false};
},async url=>{
  if(url.startsWith('/api/proofs?'))return {ok:true,json:async()=>({proofs:remoteProof?[{size:9,turn:2,board:'0'.repeat(63)+'1'+'0'.repeat(17),outcome:1,best:4}]:[]})};
  return {ok:false};
}).editor;
await remote.search();remoteProof=true;
remote.setTurn(2);remote.setTurn(1);await new Promise(resolve=>setTimeout(resolve,0));
const refreshed=await remote.search();
assert.equal(refreshed.best,6,'a verified child from another browser refutes a local saved candidate: '+JSON.stringify(remoteCalls));
assert.deepEqual(remoteCalls,[0,1]);
console.log('PASS: shared proven child supersedes a stale local result');
saved.clear();
let childNowVerified=false;const resumeInputs=[];
const childProof={size:9,turn:2,board:'0'.repeat(27)+'1'+'0'.repeat(53),outcome:1,best:4};
const reuse=harness((board,turn,budget,depth,size,resume,proofs)=>{
  resumeInputs.push({resume,proofs});
  return {...result(board,turn,budget,Math.min(4,depth)),checkpoint:{version:1,size:9,turn:1,rootLo:1,rootHi:2,depth:4,entries:[]}};
},async url=>{
  if(url.startsWith('/api/analysis/children?'))return {ok:true,json:async()=>({proofs:childNowVerified?[childProof]:[]})};
  if(url.startsWith('/api/proofs?'))return {ok:true,json:async()=>({proofs:[]})};
  return {ok:false};
}).editor;
reuse.setDepth(4);await reuse.search();childNowVerified=true;reuse.setDepth(8);await reuse.search();
assert.equal(resumeInputs[1].resume.depth,4,'deeper search resumes its checkpoint');
assert.equal(resumeInputs[1].proofs[0].board,childProof.board,'new verified loss is imported before resumed search');
console.log('PASS: resumed search imports verified losing children before engine work');
saved.clear();
const longBudgets=[];
const longSearch=harness((board,turn,budget)=>{longBudgets.push(budget);return result(board,turn,budget,1);}).editor;
longSearch.setTimeLimit(3600);
assert.equal(longSearch.getState().timeLimit,3600);
await longSearch.search();
assert.deepEqual(longBudgets,[3600000],'a one-hour selection reaches the engine as milliseconds');
longSearch.deactivate();
assert.equal(harness(result).editor.getState().timeLimit,3600,'long analysis limit survives reload');
console.log('PASS: one-hour analysis selection and persistence');
saved.clear();
const longPending=[];
const syncedCheckpoints=[];
const partial=harness(()=>new Promise(resolve=>longPending.push(resolve)),async (url,options)=>{
  if(url==='/api/analysis'&&options?.method==='PUT')syncedCheckpoints.push(JSON.parse(options.body).result.checkpoint);
  return {ok:false};
}).editor;
partial.setDepth(30);partial.setTimeLimit(3600);
const ongoing=partial.search();
await new Promise(resolve=>setTimeout(resolve,0));
const checkpointProgress={best:4,score:27,depth:12,elapsed:4000,nodes:800,pv:[4],moveScores:[{column:4,score:27,depth:12}]};
partial.progress({...checkpointProgress,checkpoint:{version:1,size:9,turn:1,rootLo:1,rootHi:2,depth:12,work:800,entries:[]}});
partial.progress({...checkpointProgress,elapsed:5000});
assert.equal(syncedCheckpoints.length,0,'frequent progress snapshots stay local during short searches');
partial.stop();longPending.shift()(result([],1,3600000,30));await ongoing;
assert.equal(syncedCheckpoints.length,1,'cancel syncs the latest checkpoint once');
assert.equal(syncedCheckpoints[0].work,800,'later UI updates do not drop the checkpoint');
const resumedAfterStop=harness((board,turn,budget,depth,size,resume)=>result(board,turn,budget,depth)).editor;
resumedAfterStop.setDepth(30);
assert.equal(resumedAfterStop.getState().result.depth,12,'the periodic checkpoint survives cancellation and reload');
console.log('PASS: long search keeps a periodic checkpoint after stopping');
saved.clear();
const pendingCandidates=[],candidateResumes=[];
const candidateStop=harness((board,turn,budget,depth,size,resume)=>{
  candidateResumes.push(resume);return new Promise(resolve=>pendingCandidates.push(resolve));
});
const candidateTask=candidateStop.editor.search();
candidateStop.editor.progress({best:4,score:12,depth:0,nodes:10,elapsed:100,
  moveScores:[{column:3,score:-48,depth:0,proven:false},{column:5,score:-48,depth:0,proven:false}]});
candidateStop.editor.stop();
assert.equal(candidateStop.element('editor-candidates').children.length,2,'stopping retains evaluations for other moves');
assert.equal(candidateStop.editor.getState().result.moveScores.length,2);
pendingCandidates.shift()(result([],1,30000,1));await candidateTask;
const continuedCandidates=candidateStop.editor.search();
assert.equal(candidateResumes[1].moveScores[0].score,-48,'a stopped search without a checkpoint seeds all candidates on retry');
pendingCandidates.shift()(result([],1,30000,1));await continuedCandidates;
console.log('PASS: interruption keeps per-move evaluations, even before the first completed root depth');
saved.clear();
const invalid=harness(result);
invalid.editor.setCell(0,2,1);
assert.ok(invalid.editor.getState().validation.floating.length);
assert.equal(invalid.element('editor-search').disabled,false,'invalid boards keep an actionable button');
assert.match(invalid.element('editor-cache-note').textContent,/下に空きマス/);
assert.equal(await invalid.editor.search(),null);
saved.clear();
let hold=false,release;
const waiting=harness(result,async url=>{
  if(url.startsWith('/api/proofs?')&&hold)return new Promise(resolve=>{release=resolve;});
  return {ok:false};
});
hold=true;
const queued=waiting.editor.search();
assert.equal(waiting.editor.getState().running,true,'a slow shared lookup immediately enters a visible busy state');
assert.doesNotMatch(waiting.editor.getState().message,/照合/,'shared lookup does not block the search');
assert.equal(waiting.element('editor-stop').hidden,false);
assert.equal(waiting.calls,0,'a bounded lookup waits briefly for verified losing moves');
waiting.editor.stop();
assert.equal(waiting.editor.getState().running,false);
release({ok:true,json:async()=>({proofs:[]})});
assert.equal(await queued,null,'a late lookup cannot start a stopped analysis');
hold=false;await waiting.editor.search();
assert.equal(waiting.calls,1,'the button can start a new analysis after stopping a lookup');
console.log('PASS: invalid boards explain the block; slow lookup can be stopped and retried');
saved.clear();
const screenshotRows=['..C.OCO..','..C.CO...','....OC...','....CO...','....OO...','....CO...','.....C...'];
const screenshotBoard=Array(100).fill(0);screenshotRows.forEach((row,r)=>[...row].forEach((stone,c)=>screenshotBoard[c*10+r]=stone==='O'?1:stone==='C'?2:0));
const screenshotKey='9:1:'+Array.from({length:9},(_,c)=>screenshotBoard.slice(c*10,c*10+9).join('')).join('');
saved.set('gravity-four-analysis-cache-v2',JSON.stringify([{key:screenshotKey,requestedDepth:81,budget:3600000,
  result:{best:1,score:99997,depth:2,proven:true,reason:5,turn:1}}]));
const screenshot=harness(result).editor;
screenshot.loadPosition(screenshotBoard,9,1);
assert.equal(screenshot.getState().result,null,'the screenshot false mate is dropped from browser storage');
console.log('PASS: impossible short mate is ignored in persisted browser cache');
