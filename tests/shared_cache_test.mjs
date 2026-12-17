import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import worker from '../dist/server/index.js';
const pagesOrigin='https://kokilux.github.io',apiOrigin='https://gravity-four.example.test',syncKey='fixture-only-test-key';
const rows=new Map(),checkpoints=new Map(),verified=new Map(),moveRows=new Map(),manualRows=new Map();
const db={async batch(statements){return Promise.all(statements.map(statement=>statement.run()));},prepare(sql){return {bind(...args){
  assert.ok(args.length<=100,'D1 accepts at most 100 bound parameters per query');
  return {
  async first(){if(sql.includes('proven_positions'))return args.map(key=>verified.get(key)).find(Boolean)||null;
    const x=sql.includes('analysis_checkpoints')?checkpoints.get(args[0]):rows.get(args[0]);return x&&{result:JSON.stringify(x.result),requested_depth:x.requestedDepth,budget:x.budget};},
  async all(){if(sql.includes('manual_move_marks'))return {results:[...manualRows.values()].filter(row=>row.position_key===args[0])};
    if(sql.includes('move_evaluations'))return {results:[...moveRows.values()].filter(row=>args.includes(row.position_key))};
    return {results:args.flatMap(key=>verified.has(key)?[{position_key:key,...verified.get(key)}]:[])};},
  async run(){if(sql.startsWith('DELETE FROM analysis_cache')){rows.delete(args[0]);return;}
    if(sql.startsWith('DELETE FROM manual_move_marks')){manualRows.delete(args[0]+':'+args[1]);return;}
    if(sql.includes('INSERT INTO manual_move_marks')){manualRows.set(args[0]+':'+args[1],{position_key:args[0],column:args[1],mark:args[2]});return;}
    if(sql.startsWith('DELETE FROM analysis_checkpoints')){checkpoints.delete(args[0]);return;}
    if(sql.includes('INSERT INTO proven_positions')){verified.set(args[0],{outcome:1,best:args[5],verified:1});return;}
    if(sql.includes('INSERT INTO move_evaluations')){const [key,column,result,depth,proven]=args,id=key+':'+column,old=moveRows.get(id);
      if(!old||proven>old.proven||proven===old.proven&&depth>=old.depth)moveRows.set(id,{position_key:key,column,result,depth,proven});return;}
    if(sql.includes('analysis_checkpoints')){const [key,depth,encoded]=args,old=checkpoints.get(key),result=JSON.parse(encoded);
      if(!old||depth>old.depth||depth===old.depth&&result.checkpoint.work>(old.result.checkpoint.work??old.result.nodes??0))checkpoints.set(key,{depth,result});return;}
    const [key,encoded,requestedDepth,budget,rank]=args,old=rows.get(key);if(!old||rank>old.rank||old.result.reason===7)rows.set(key,{result:JSON.parse(encoded),requestedDepth,budget,rank});}
};}};}};
const url='https://example.test/api/analysis',board='0'.repeat(42),query=new URLSearchParams({size:7,turn:1,board});
const get=()=>worker.fetch(new Request(url+'?'+query),{DB:db});
const put=(result,depth=8,budget=1000)=>worker.fetch(new Request(url,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({size:7,turn:1,board,requestedDepth:depth,budget,result})}),{DB:db});
assert.equal((await get()).status,404);
assert.equal((await put({best:3,score:12,depth:8,nodes:340,pv:[3]})).status,200);
let saved=await (await get()).json();assert.equal(saved.result.best,3);assert.equal(saved.result.nodes,340);
await put({best:2,score:3,depth:3,nodes:10,pv:[2]},3);saved=await (await get()).json();assert.equal(saved.result.best,3,'weaker result must not replace deeper search');
await put({best:4,score:0,depth:4,forcedMove:true,nodes:30000,pv:[4]},4);saved=await (await get()).json();assert.equal(saved.result.best,4,'forced result is prioritized');
assert.equal((await worker.fetch(new Request(url+'?size=7&turn=1&board='+board.slice(1)+'1'),{DB:db})).status,400,'floating position rejected');
assert.equal((await put({best:9,score:0,depth:4})).status,400,'illegal best rejected');
const checkpoint={version:1,size:7,turn:1,rootLo:12,rootHi:34,depth:5,entries:[[1,2,35,3,3,0]]};
assert.equal((await put({best:3,score:9,depth:5,checkpoint},8)).status,200);
saved=await (await get()).json();assert.equal(saved.result.best,4,'best forced result remains visible');
assert.equal(saved.resume.checkpoint.depth,5,'checkpoint is independent of the best result');
assert.equal((await put({best:3,score:10,depth:20,elapsed:3600000,pv:[3]},20,3600000)).status,200,'one-hour analysis is accepted');
saved=await (await get()).json();assert.equal(saved.result.best,4,'a longer uncertain search must not displace a forced result');
assert.equal(saved.resume.checkpoint.depth,5);
assert.equal((await put({best:3,score:16,depth:4,interrupted:true,
  moveScores:[{column:1,score:19,depth:4},{column:3,score:-12,depth:3}]},8,0)).status,200);
saved=await (await get()).json();
assert.equal(saved.result.best,4,'a lower-ranked interrupted result does not replace the strongest root result');
assert.equal(saved.result.moveScores.find(move=>move.column===1).score,19,'each move survives independently of the root ranking');
assert.equal((await put({best:3,score:17,depth:3,interrupted:true,
  moveScores:[{column:1,score:99,depth:2},{column:3,score:27,depth:7}]},8,0)).status,200);
saved=await (await get()).json();
assert.equal(saved.result.moveScores.find(move=>move.column===1).score,19,'a shallower new value does not reset another move');
assert.equal(saved.result.moveScores.find(move=>move.column===3).score,27,'an individually deeper move is retained');
const staleKey='7:1:'+('0'.repeat(42));
rows.set(staleKey,{result:{best:3,score:99999,depth:1,proven:true,reason:7},requestedDepth:42,budget:120000,rank:100220000});
assert.equal((await get()).status,404,'unverified historical certainty is not shown');
assert.equal((await put({best:3,score:18,depth:5,nodes:200,pv:[3]},5)).status,200);
assert.equal((await (await get()).json()).result.score,18,'a new search replaces the stale high-rank result');
const screenshotRows=['..C.OCO..','..C.CO...','....OC...','....CO...','....OO...','....CO...','.....C...'];
const screenshotBoard=Array.from({length:9},(_,c)=>Array.from({length:9},(_,r)=>screenshotRows[r]?.[c]==='O'?'1':screenshotRows[r]?.[c]==='C'?'2':'0').join('')).join('');
const screenshotKey='9:1:'+screenshotBoard,screenshotQuery=new URLSearchParams({size:9,turn:1,board:screenshotBoard});
rows.set(screenshotKey,{result:{best:1,score:99997,depth:2,proven:true,reason:5},requestedDepth:81,budget:3600000,rank:103800000});
assert.equal((await worker.fetch(new Request(url+'?'+screenshotQuery),{DB:db})).status,404,'the exact screenshot false win is hidden');
const screenshotPut={size:9,turn:1,board:screenshotBoard,requestedDepth:81,budget:3600000};
const writeScreenshot=result=>worker.fetch(new Request(url,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({...screenshotPut,result})}),{DB:db});
assert.equal((await writeScreenshot({best:1,score:99997,depth:2,proven:true})).status,400,'the false win cannot be saved again');
assert.equal((await writeScreenshot({best:6,score:80,depth:5})).status,200);
assert.equal((await (await worker.fetch(new Request(url+'?'+screenshotQuery),{DB:db})).json()).result.score,80,'fresh analysis replaces the corrupt stronger cache');
assert.equal((await put({best:3,score:10,depth:20,pv:[3]},20,3600001)).status,400,'budget above the UI limit is rejected');
const childBoard='1'+'0'.repeat(41);
assert.equal((await worker.fetch(new Request(url,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({size:7,turn:2,board:childBoard,requestedDepth:30,budget:120000,result:{best:3,score:99969,depth:24,proven:true}})}),{DB:db})).status,400,'an unverified long mate is not saved');
const children=await (await worker.fetch(new Request('https://example.test/api/analysis/children?'+query),{DB:db})).json();
assert.equal(children.proofs.length,0,'an unverified child cache is not treated as proof');
verified.set('7:2:'+childBoard,{outcome:1,best:3});
const certified=await (await worker.fetch(new Request('https://example.test/api/analysis/children?'+query),{DB:db})).json();
assert.ok(certified.proofs.some(proof=>proof.board===childBoard),'a verified child is shared with its parent');
verified.delete('7:2:'+childBoard);
verified.set('7:2:'+('0'.repeat(36)+'1'+'0'.repeat(5)),{outcome:1,best:2});
const reflectedChild=await (await worker.fetch(new Request('https://example.test/api/analysis/children?'+query),{DB:db})).json();
assert.ok(reflectedChild.proofs.some(proof=>proof.board===childBoard&&proof.best===4),'a reflected winning child uses the correct column');
const page=await worker.fetch(new Request('https://example.test/analysis.html'),{DB:db});
assert.equal(page.status,200);
assert.equal(page.headers.get('cache-control'),'no-store','published fixes should be visible on reload');
const left='0'.repeat(6)+'1'+'0'.repeat(35),right='0'.repeat(30)+'1'+'0'.repeat(11);
const mirroredQuery=new URLSearchParams({size:7,turn:2,board:right});
const mirrorCheckpoint={version:1,size:7,turn:2,rootLo:102,rootHi:304,depth:6,entries:[[12,13,14,3,2,0]]};
const mirrorPut=body=>worker.fetch(new Request(url,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({size:7,turn:2,board:left,requestedDepth:9,budget:1200,result:body})}),{DB:db});
assert.equal((await mirrorPut({best:2,score:14,depth:6,pv:[2,3,4],moveScores:[{column:2,score:14,depth:6},{column:1,score:-9,depth:4}],checkpoint:mirrorCheckpoint})).status,200);
let mirrorRead=await (await worker.fetch(new Request(url+'?'+mirroredQuery),{DB:db})).json();
assert.equal(mirrorRead.result.best,4,'reflected position reuses the saved move');
assert.deepEqual(mirrorRead.result.pv,[4,3,2]);
assert.deepEqual(mirrorRead.result.moveScores.map(move=>move.column),[4,5],'per-column scores are reflected with the board');
assert.deepEqual(mirrorRead.result.moveScores.map(move=>move.score),[14,-9]);
assert.equal(mirrorRead.resume.best,4,'the checkpoint root move is reflected');
assert.deepEqual(mirrorRead.resume.checkpoint.entries,mirrorCheckpoint.entries,'canonical TT entries keep their coordinates');
rows.set('7:2:'+right,{result:{best:5,score:18,depth:8,pv:[5]},requestedDepth:10,budget:2000,rank:802000});
mirrorRead=await (await worker.fetch(new Request(url+'?'+new URLSearchParams({size:7,turn:2,board:left})),{DB:db})).json();
assert.equal(mirrorRead.result.best,1,'legacy reflected records can outrank new records');
assert.equal(mirrorRead.resume.checkpoint.depth,6,'a checkpoint is read independently of the strongest result');
const pictured=Array.from({length:9},(_,c)=>({4:'1212',5:'21212',7:'1'}[c]||'').padEnd(9,'0')).join('');
const picturedKey='9:1:'+pictured,picturedQuery=new URLSearchParams({size:9,turn:1,board:pictured});
rows.set(picturedKey,{result:{best:2,score:99995,depth:15,reason:5,proven:true},requestedDepth:81,budget:3600000,rank:103800000});
assert.equal((await worker.fetch(new Request(url+'?'+picturedQuery),{DB:db})).status,404,'pictured false mate in five is not reused');
assert.equal((await worker.fetch(new Request(url,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({size:9,turn:1,board:pictured,requestedDepth:81,budget:3600000,result:{best:2,score:99995,depth:15,proven:true}})}),{DB:db})).status,400);
const certifiedBoard='000000000000000000000000000200000000121100000122100000210000000200000000000000000';
const certifiedPut=best=>worker.fetch(new Request(url,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({size:9,turn:1,board:certifiedBoard,requestedDepth:20,budget:120000,result:{best,score:99987,depth:13,proven:true,certificate:'forcing-threat'}})}),{DB:db});
assert.equal((await certifiedPut(4)).status,200,'independently checked long forcing certificate survives');
assert.equal((await certifiedPut(0)).status,400,'an invented certificate cannot authorize a long mate');
const threatened='0'.repeat(12)+'222'+'0'.repeat(27);
const threatenedResponse=await worker.fetch(new Request(url,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({size:7,turn:1,board:threatened,requestedDepth:8,budget:1000,
  result:{best:2,score:10,depth:4,moveScores:[{column:0,score:-99998,depth:2,proven:true},{column:1,score:-99996,depth:4,proven:true},{column:2,score:10,depth:4}]}})}),{DB:db});
assert.equal(threatenedResponse.status,200);
const threatenedGet=await worker.fetch(new Request(url+'?'+new URLSearchParams({size:7,turn:1,board:threatened})),{DB:db});
const threatenedSaved=(await threatenedGet.json()).result;
assert.equal(threatenedSaved.moveScores.find(move=>move.column===0).score,-99998,'an immediate losing move is shared');
assert.equal(threatenedSaved.moveScores.find(move=>move.column===1).score,null,'an unverified longer loss is not shared as certain');
const central=Array.from({length:9},(_,c)=>c===4?'12121'+'0'.repeat(4):'0'.repeat(9)).join('');
const centralWrite=await worker.fetch(new Request(url,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({size:9,turn:2,board:central,requestedDepth:20,budget:30000,
  result:{best:3,score:-48,depth:16,moveScores:[{column:3,score:-48,depth:13},{column:5,score:-10,depth:12}]}})}),{DB:db});
assert.equal(centralWrite.status,200);
const centralRead=(await (await worker.fetch(new Request(url+'?'+new URLSearchParams({size:9,turn:2,board:central})),{DB:db})).json()).result;
assert.equal(centralRead.moveScores.find(move=>move.column===3).score,centralRead.moveScores.find(move=>move.column===5).score);
assert.equal(centralRead.moveScores.find(move=>move.column===3).depth,centralRead.moveScores.find(move=>move.column===5).depth);
const manualUrl='https://example.test/api/manual-moves',manualQuery=new URLSearchParams({size:9,turn:2,board:central});
const mark=(board,column,value)=>worker.fetch(new Request(manualUrl,{method:'PUT',headers:{'content-type':'application/json'},
  body:JSON.stringify({size:9,turn:2,board,column,mark:value})}),{DB:db});
assert.equal((await mark(central,3,'loss')).status,200);
let marked=(await (await worker.fetch(new Request(manualUrl+'?'+manualQuery),{DB:db})).json()).marks;
assert.deepEqual(marked,[{column:3,mark:'loss'},{column:5,mark:'loss'}],'symmetric manually marked moves share one record');
assert.equal((await mark(central,5,'win')).status,200);
marked=(await (await worker.fetch(new Request(manualUrl+'?'+manualQuery),{DB:db})).json()).marks;
assert.deepEqual(marked,[{column:3,mark:'win'},{column:5,mark:'win'}]);
assert.equal((await mark(central,3,null)).status,200);
assert.deepEqual((await (await worker.fetch(new Request(manualUrl+'?'+manualQuery),{DB:db})).json()).marks,[]);
assert.equal((await mark(central,9,'win')).status,400);
assert.equal((await mark(central,3,'maybe')).status,400);
assert.equal((await mark(central,3,'loss')).status,200);
assert.equal((await (await worker.fetch(new Request(url+'?'+new URLSearchParams({size:9,turn:2,board:central})),{DB:db})).json()).result.moveScores.find(m=>m.column===3).proven,false,
  'manual labels never become verified engine proof');
const storedLosses=await (await worker.fetch(new Request('https://example.test/api/analysis/children?'+new URLSearchParams({size:7,turn:1,board:threatened})),{DB:db})).json();
assert.ok(storedLosses.proofs.some(proof=>proof.board[0]==='1'&&proof.outcome===1),'confirmed losing moves are durable winning-child proofs');
const tactical=JSON.parse(readFileSync(new URL('../benchmarks/tactical-cases.json',import.meta.url),'utf8'))[0];
const tacticalBoard=Array.from({length:9},(_,c)=>tactical.board.slice(c*10,c*10+9).join('')).join('');
const tacticalPut=await worker.fetch(new Request(url,{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({size:9,turn:2,board:tacticalBoard,requestedDepth:8,budget:1000,
  result:{best:1,score:-172,depth:8,moveScores:[{column:5,score:-99994,depth:6,proven:true,certificate:'opponent-forcing-threat',reply:4},
    {column:1,score:-99994,depth:6,proven:true,certificate:'opponent-forcing-threat',reply:0}]}})}),{DB:db});
assert.equal(tacticalPut.status,200);
const tacticalRead=(await (await worker.fetch(new Request(url+'?'+new URLSearchParams({size:9,turn:2,board:tacticalBoard})),{DB:db})).json()).result;
assert.equal(tacticalRead.moveScores.find(move=>move.column===5).proven,true,'independently verified forcing loss is stored');
assert.equal(tacticalRead.moveScores.find(move=>move.column===1).proven,false,'invented forcing certificate is discarded');
const forcedChildren=await (await worker.fetch(new Request('https://example.test/api/analysis/children?'+new URLSearchParams({size:9,turn:2,board:tacticalBoard})),{DB:db})).json();
assert.ok(forcedChildren.proofs.some(proof=>proof.board[5*9]==='2'&&proof.outcome===1),'a forcing loss becomes a reusable descendant proof');
console.log('PASS: shared D1 search cache, strongest result, validation, Worker pages');

const syncEnv={DB:db,PAGES_ORIGIN:pagesOrigin,SYNC_KEY:syncKey};
const sync=(path,method='GET',body,origin=pagesOrigin,key=syncKey)=>worker.fetch(
  new Request(apiOrigin+path,{method,headers:{Origin:origin,...(key&&{Authorization:'Bearer '+key}),
    ...(body&&{'Content-Type':'application/json'})},body:body&&JSON.stringify(body)}),syncEnv
);
const preflight=await sync('/api/sync','OPTIONS',undefined,pagesOrigin,'');
assert.equal(preflight.status,204);
assert.equal(preflight.headers.get('Access-Control-Allow-Origin'),pagesOrigin);
assert.match(preflight.headers.get('Access-Control-Allow-Headers'),/Authorization/);
assert.equal((await sync('/api/sync','GET',undefined,'https://other.example')).status,403);
assert.equal((await sync('/api/analysis?'+query,'GET',undefined,pagesOrigin,'')).status,401);
assert.equal((await sync('/api/sync','GET',undefined,pagesOrigin,'incorrect')).status,401);
assert.equal((await sync('/api/sync')).status,200);

const sharedQuery=new URLSearchParams({size:7,turn:2,board});
const sharedCheckpoint={...checkpoint,turn:2};
assert.equal((await sync('/api/analysis','PUT',{size:7,turn:2,board,requestedDepth:8,budget:1000,
  result:{best:3,score:9,depth:5,checkpoint:sharedCheckpoint}})).status,200);
const fromSecondDevice=await (await sync('/api/analysis?'+sharedQuery)).json();
assert.equal(fromSecondDevice.result.best,3);
assert.deepEqual(fromSecondDevice.resume.checkpoint,{...sharedCheckpoint,work:0});
for(const work of [4000,2000])assert.equal((await sync('/api/analysis','PUT',{size:7,turn:2,board,requestedDepth:8,budget:1000,
  result:{best:3,score:9,depth:5,checkpoint:{...sharedCheckpoint,work}}})).status,200);
assert.equal((await (await sync('/api/analysis?'+sharedQuery)).json()).resume.checkpoint.work,4000,'new work at the same depth replaces an older checkpoint without regressing');
assert.equal((await sync('/api/manual-moves','PUT',{size:7,turn:2,board,column:2,mark:'win'})).status,200);
assert.deepEqual((await (await sync('/api/manual-moves?'+sharedQuery)).json()).marks,[
  {column:2,mark:'win'},{column:4,mark:'win'}
]);
console.log('PASS: authenticated GitHub Pages clients share results, checkpoints and manual marks');

const proofBatch=[];
for(const stone of ['1','2'])for(let column=0;column<9;column++){
  proofBatch.push({size:9,turn:1,board:'0'.repeat(column*9)+stone+'0'.repeat(80-column*9),outcome:1,best:0});
}
const lastParent=proofBatch.at(-1).board;
const lastChild=lastParent.slice(0,73)+'1'+lastParent.slice(74);
verified.set('9:2:'+lastChild,{outcome:-1,best:null,verified:1});
const proofResponse=await sync('/api/proofs','POST',{proofs:proofBatch});
assert.equal(proofResponse.status,200);
assert.deepEqual(await proofResponse.json(),{saved:proofBatch.length,verified:1},'finds an outcome in the second lookup');
console.log('PASS: proof lookups span multiple D1 queries within the parameter limit');
