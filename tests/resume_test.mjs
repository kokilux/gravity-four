import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {performance} from 'node:perf_hooks';
const root=new URL('../',import.meta.url),ctx=vm.createContext({performance,setTimeout,Map,Uint8Array,Uint32Array,Int8Array,Int16Array,Int32Array});
vm.runInContext(readFileSync(new URL('src/geometry.js',root),'utf8')+'\n'+readFileSync(new URL('src/strong-js.js',root),'utf8'),ctx);
const engine=vm.runInContext('createStrongJavaScriptEngine()',ctx),board=Array(100).fill(0);
board[30]=1;board[40]=2;board[31]=1;board[41]=2;
for(const size of [7,9]){
  const first=await engine.search(board,1,3000,3,{size,tactical:false,resumable:true});
  assert.equal(first.depth,3);assert.equal(first.checkpoint?.depth,3);assert.ok(first.checkpoint.entries.length);
  const depths=[];
  const resumed=await vm.runInContext('createStrongJavaScriptEngine()',ctx).search(board,1,3000,4,{size,tactical:false,resumable:true,uninterrupted:true,resume:first,progress:data=>depths.push(data.depth)});
  assert.equal(resumed.resumedFrom,3);assert.equal(resumed.depth,4);
  assert.ok(depths.every(depth=>depth>=3),'resumed analysis skips completed shallow iterations');
  assert.ok(resumed.checkpoint.work>first.checkpoint.work,'checkpoint accounts for new work at the resumed position');
  const fresh=await vm.runInContext('createStrongJavaScriptEngine()',ctx).search(board,1,3000,4,{size,tactical:false});
  assert.equal(resumed.score,fresh.score);assert.equal(resumed.best,fresh.best);
  const refuted=board.slice(),rows=size===7?6:9;let row=0;
  while(refuted[first.best*10+row])row++;
  refuted[first.best*10+row]=1;
  const packed=Array.from({length:size},(_,c)=>refuted.slice(c*10,c*10+rows).join('')).join('');
  const corrected=await vm.runInContext('createStrongJavaScriptEngine()',ctx).search(board,1,1000,4,{size,tactical:false,resumable:true,resume:first,
    provenPositions:[{size,turn:2,board:packed,outcome:1,best:0}]});
  assert.notEqual(corrected.best,first.best,'new winning reply refutes the old root move');
  assert.equal(corrected.resumedFrom,0,'a refuted root recommendation restarts iterative depth');
}
console.log('PASS: 6×7 and 9×9 continue at the next depth with a restored transposition table');
