import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=name=>readFileSync(new URL('../src/'+name+'.js',import.meta.url),'utf8');
const {create,geometry,verify}=Function(read('geometry')+'\n'+read('strong-js')+
  ';return {create:createStrongJavaScriptEngine,geometry:gravityGeometry,verify:gravityShortMateClaim}')();
const run=(board,turn,size,depth)=>create().search(board,turn,5000,depth,
  {size,tactical:false,resumable:true,uninterrupted:true});
for(const size of [7,9]){
  const b=Array(100).fill(0);
  b[0]=b[10]=b[20]=2;
  const block=await run(b,1,size,6);
  assert.equal(block.best,3);assert.equal(block.depth,6);
  const fork=Array(100).fill(0);fork[20]=fork[30]=1;
  const win=await run(fork,1,size,3);
  assert.ok(win.proven&&win.score===99997&&verify(fork,1,size,win.score,win.best));
  // Independent exhaustive three-ply oracle, including every legal defence.
  const {windows,rows}=geometry(size);
  const won=(board,t)=>windows.some(w=>w.every(i=>board[i]===t));
  function solve(board,t,d){
    let best=-1;
    for(let c=0;c<size;c++){
      let r=0;while(r<rows&&board[c*10+r])r++;
      if(r===rows)continue;
      board[c*10+r]=t;
      const value=won(board,t)?1:d===1?0:-solve(board,3-t,d-1);
      board[c*10+r]=0;best=Math.max(best,value);
    }
    return best;
  }
  let seed=106;
  for(let trial=0;trial<40;trial++){
    const board=Array(100).fill(0),h=Array(size).fill(0);
    let t=1;
    for(let j=0;j<10+trial%20;j++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      const c=seed%size;if(h[c]===rows)continue;
      const i=c*10+h[c];board[i]=t;
      if(won(board,t)){board[i]=0;continue;}
      h[c]++;t=3-t;
    }
    const expected=solve(board,t,3),result=await run(board,t,size,3);
    if(expected)assert.equal(Math.sign(result.score)*Number(result.proven),expected);
    if(Math.abs(result.score)>=99997)assert.equal(Math.sign(result.score),expected);
  }
}
console.log('PASS: forced blocks, forks and 80 exhaustive three-ply comparisons');
// Both colours complete four on row 8 of column 4. Supporting that
// square loses; once supported, either player wins before row 9.
const shared=Array(100).fill(0);
['12112211','12221112','22121221','211211','12112212','21221122','12111212'].forEach((col,c)=>
  [...col].forEach((v,r)=>shared[c*10+r]=Number(v)));
for(const t of [1,2]){
  const r=await run(shared,t,9,4);
  const bad=r.moveScores.find(m=>m.column===3);
  assert.ok(bad.proven&&bad.score< -99888);
  const ready=shared.slice();ready[36]=3-t;
  const win=await run(ready,t,9,4);
  assert.equal(win.best,3);assert.equal(win.score,99999);
}
