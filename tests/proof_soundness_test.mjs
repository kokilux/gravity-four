import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {performance} from 'node:perf_hooks';
const root=new URL('../',import.meta.url),ctx=vm.createContext({performance,setTimeout,Map,Uint8Array,Uint32Array,Int8Array,Int16Array,Int32Array});
vm.runInContext(readFileSync(new URL('src/geometry.js',root),'utf8')+'\n'+readFileSync(new URL('src/strong-js.js',root),'utf8'),ctx);
const engine=vm.runInContext('createStrongJavaScriptEngine()',ctx);
for(const size of [7,9])for(let trial=0;trial<20;trial++){
  const rows=size===7?6:9,board=Array(100).fill(0),heights=Array(size).fill(rows);
  for(let c=0;c<size;c++)for(let r=0;r<rows;r++)board[c*10+r]=(r+2*c+trial)%4<2?1:2;
  for(let k=0;k<4+trial%3;k++){const c=(k*3+trial)%size;board[c*10+--heights[c]]=0;}
  const turn=1+trial%2,baseline=await vm.runInContext('createStrongJavaScriptEngine()',ctx).search(board,turn,1500,100,{size,tactical:false});
  const proven=await engine.search(board,turn,1500,100,{size,resumable:true,tactical:false});
  assert.ok(proven.proven);assert.equal(Math.sign(proven.score)||0,Math.sign(baseline.score)||0);
  assert.ok(proven.provenPositions.every(p=>p.outcome===1||p.outcome===-1));
  for(const proof of proven.provenPositions.slice(0,6)){
    const candidate=Array(100).fill(0);
    for(let c=0;c<size;c++)for(let r=0;r<rows;r++)candidate[c*10+r]=Number(proof.board[c*rows+r]);
    const terminal=vm.runInContext('gravityGeometry('+size+').windows',ctx).some(line=>line.every(i=>candidate[i]===3-proof.turn));
    if(terminal){assert.equal(proof.outcome,-1);continue;}
    const reference=await vm.runInContext('createStrongJavaScriptEngine()',ctx).search(candidate,proof.turn,1500,100,{size,tactical:false});
    assert.equal(Math.sign(reference.score),proof.outcome,'each recorded proof must agree with an independent search');
  }
}
console.log('PASS: proven-position reuse agrees with fresh endgame search on both board sizes');
