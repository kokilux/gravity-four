import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {performance} from 'node:perf_hooks';
import worker from '../dist/server/index.js';
const root=new URL('../',import.meta.url),ctx=vm.createContext({performance,setTimeout,Map,Uint8Array,Uint32Array,Int8Array,Int16Array,Int32Array});
vm.runInContext(readFileSync(new URL('src/geometry.js',root),'utf8')+'\n'+readFileSync(new URL('src/strong-js.js',root),'utf8'),ctx);
const engine=vm.runInContext('createStrongJavaScriptEngine()',ctx),board=Array(100).fill(0);
for(let r=0;r<3;r++)board[3*10+r]=1;
const proven=await engine.search(board,1,100,5,{size:7,resumable:true});
assert.ok(proven.proven);assert.equal(proven.best,3);
const win=proven.provenPositions.find(p=>p.turn===1&&p.outcome===1);
const loss=proven.provenPositions.find(p=>p.turn===2&&p.outcome===-1);
assert.ok(win&&loss,'winning root and terminal losing child are both saved');
const rows=new Map();
const db={
  prepare(sql){
    return {bind(...args){
      return {sql,args,async all(){
        if(sql.includes('move_evaluations'))return {results:[]};
        if(sql.includes('position_key IN'))return {results:args.filter(key=>rows.get(key)?.verified).map(key=>({position_key:key,outcome:rows.get(key).outcome}))};
        const [size,pieces,max]=args;
        return {results:[...rows.values()].filter(p=>p.verified&&p.size===size&&p.pieces>=pieces&&p.pieces<=max)};
      }};
    }};
  },
  async batch(statements){for(const stmt of statements){const [key,size,turn,packed,pieces,outcome,best,verified]=stmt.args;
    if(!rows.has(key)||verified&&!rows.get(key).verified)rows.set(key,{size,turn,board:packed,pieces,outcome,best,verified});}}
};
const url='https://example.test/api/proofs',post=await worker.fetch(new Request(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({proofs:proven.provenPositions})}),{DB:db});
assert.equal(post.status,200);assert.equal(rows.size,proven.provenPositions.length);
assert.equal((await post.clone().json()).verified,proven.provenPositions.length);
const response=await worker.fetch(new Request(url+'?'+new URLSearchParams({size:7,turn:1,board:win.board})),{DB:db});
assert.equal(response.status,200);const shared=(await response.json()).proofs;
assert.ok(shared.some(p=>p.board===win.board&&p.outcome===1));
const bogus={size:7,turn:1,board:'0'.repeat(42),outcome:1,best:3};
const untrusted=await worker.fetch(new Request(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({proofs:[bogus]})}),{DB:db});
assert.equal((await untrusted.json()).verified,0,'unsupported claims are saved but never used for pruning');
const reused=await vm.runInContext('createStrongJavaScriptEngine()',ctx).search(board,1,1000,5,{size:7,resumable:true,provenPositions:shared});
assert.equal(reused.best,3);assert.equal(reused.proofHits,1);assert.equal(reused.nodes,0,'stored proof ends search immediately');
// A saved win/loss outcome says nothing about the number of moves to mate.
const distant=Array(100).fill(0);for(const [col,pieces] of [[4,[1,2,1,2]],[5,[2]],[6,[1,1,2,1]]])pieces.forEach((color,row)=>distant[col*10+row]=color);
const distantKey=Array.from({length:9},(_,col)=>distant.slice(col*10,col*10+9).join('')).join('');
const claimed=await vm.runInContext('createStrongJavaScriptEngine()',ctx).search(distant,2,100,9,{size:9,resumable:true,
  provenPositions:[{size:9,turn:2,board:distantKey,outcome:1,best:5}]});
assert.equal(claimed.reason,7);assert.equal(claimed.score,99889);assert.equal(claimed.depth,0);
const historical={best:5,score:99999,depth:1,reason:7,proven:true};
let verifiedHistorical=false;
const oldCache={prepare(sql){return {bind(){return {async all(){return {results:[]};},async first(){return sql.includes('proven_positions')
  ?verifiedHistorical?{outcome:1}:null:{result:JSON.stringify(historical),requested_depth:81,budget:15000};}};}};}};
const oldResponse=await worker.fetch(new Request('https://example.test/api/analysis?'+new URLSearchParams({size:9,turn:2,board:distantKey})),{DB:oldCache});
assert.equal(oldResponse.status,404,'a claimed outcome without a verified proof is not reused');
verifiedHistorical=true;
const verifiedResponse=await worker.fetch(new Request('https://example.test/api/analysis?'+new URLSearchParams({size:9,turn:2,board:distantKey})),{DB:oldCache});
assert.equal(verifiedResponse.status,404,'a verified outcome does not make a false mate-in-one distance true');
const edge=Array(100).fill(0),mirrored=Array(100).fill(0);for(let r=0;r<3;r++){edge[60+r]=1;mirrored[r]=1;}
const edgeProof=await vm.runInContext('createStrongJavaScriptEngine()',ctx).search(edge,1,100,5,{size:7,resumable:true});
const mirroredResult=await vm.runInContext('createStrongJavaScriptEngine()',ctx).search(mirrored,1,1000,5,{size:7,resumable:true,
  provenPositions:edgeProof.provenPositions.filter(p=>p.turn===1)});
assert.equal(mirroredResult.best,0,'mirrored proof returns the mirrored winning column');assert.equal(mirroredResult.proofHits,1);
const newBoard=Array(100).fill(0),forbidden=newBoard.slice();forbidden[30]=1;
const childBoard=Array.from({length:7},(_,c)=>forbidden.slice(c*10,c*10+6).join('')).join('');
const inherited=await vm.runInContext('createStrongJavaScriptEngine()',ctx).search(newBoard,1,1000,2,{size:7,resumable:true,tactical:false,
  provenPositions:[{size:7,turn:2,board:childBoard,outcome:-1,best:null}]});
assert.notEqual(inherited.score,99998,'a child outcome without distance cannot become a two-ply mate');
if(inherited.proven)assert.equal(inherited.score,99889,'the imported outcome has unknown distance');
const avoid=await vm.runInContext('createStrongJavaScriptEngine()',ctx).search(newBoard,1,1000,2,{size:7,resumable:true,tactical:false,
  provenPositions:[{size:7,turn:2,board:childBoard,outcome:1,best:3}]});
assert.notEqual(avoid.best,3,'known losing continuation is avoided while alternatives exist');
const threat=Array(100).fill(0);for(let r=0;r<3;r++)threat[2*10+r]=2;
const losingMoves=await vm.runInContext('createStrongJavaScriptEngine()',ctx).search(threat,1,150,4,{size:7,resumable:true,tactical:false});
const losses=losingMoves.moveScores.filter(move=>move.proven&&move.score< -99888);
assert.equal(losses.length,6,'all moves that ignore the immediate threat are proven losses');
for(const move of losses){
  const child=threat.slice();child[move.column*10]=1;
  const packed=Array.from({length:7},(_,c)=>child.slice(c*10,c*10+6).join('')).join('');
  assert.ok(losingMoves.provenPositions.some(p=>p.board===packed&&p.turn===2&&p.outcome===1),
    'each losing move is recorded as a winning child for future ancestor searches');
}
const savedLoss=losingMoves.provenPositions.find(p=>p.turn===2&&p.outcome===1&&p.board[0]==='1'&&p.board.slice(2*6,2*6+6)==='222000'&&p.board.replaceAll('0','').length===4);
assert.ok(savedLoss);
const uploaded=await worker.fetch(new Request(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({proofs:[savedLoss]})}),{DB:db});
assert.equal((await uploaded.json()).verified,1,'the server verifies the opponent response before sharing it: '+JSON.stringify(savedLoss));
const revisit=await vm.runInContext('createStrongJavaScriptEngine()',ctx).search(threat,1,200,4,{size:7,resumable:true,tactical:false,provenPositions:[savedLoss]});
assert.equal(revisit.moveScores.find(move=>move.column===0).score,-99889,'the next search reuses the saved losing child without evaluating it again');
// A verified descendant may prove a win without proving the number of
// additional moves. The parent must not turn that into a fictitious mate.
const pictured=Array(100).fill(0);
for(const [column,pieces] of [[4,[1,2,1,2]],[5,[2,1,2,1,2]],[7,[1]]])pieces.forEach((color,row)=>pictured[column*10+row]=color);
assert.equal(vm.runInContext('gravityShortMateClaim',ctx)(pictured,1,9,99995,2),false,'pictured position has no five-ply win');
const descendant=pictured.slice();descendant[20]=1;descendant[10]=2;descendant[44]=1;descendant[45]=2;
const packed=Array.from({length:9},(_,c)=>descendant.slice(c*10,c*10+9).join('')).join('');
const inheritedOutcome=await vm.runInContext('createStrongJavaScriptEngine()',ctx).search(pictured,1,2000,7,{size:9,resumable:true,tactical:false,
  provenPositions:[{size:9,turn:1,board:packed,outcome:1,best:4}]});
assert.ok(inheritedOutcome.score!==99995,'a distant outcome is not presented as mate in five');
if(inheritedOutcome.proven)assert.equal(Math.abs(inheritedOutcome.score),99889,'the inherited outcome has unknown distance');
console.log('PASS: wins/losses are recorded, shared, reused and avoided');
