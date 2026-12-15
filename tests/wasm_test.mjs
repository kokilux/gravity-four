import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
const wasm=readFileSync(new URL('../src/engine.wasm',import.meta.url));
const {instance}=await WebAssembly.instantiate(wasm,{env:{now:()=>performance.now(),progress:()=>{}}});
const e=instance.exports;e.initialize();
const board=new Uint8Array(e.memory.buffer,e.get_input_pointer(),100);
function put(c,s){let r=0;while(board[c*10+r])r++;assert.ok(r<e.get_size());board[c*10+r]=s;}
function legalPV(turn,size) {
  const copy=Uint8Array.from(board),height=Array.from({length:size},(_,c)=>{let r=0;while(r<size&&copy[c*10+r])r++;return r;});
  const pv=Array.from(new Int32Array(e.memory.buffer,e.get_pv_pointer(),e.get_pv_length()));
  for(const c of pv){assert.ok(c>=0&&c<size&&height[c]<size);copy[c*10+height[c]++]=turn;turn=3-turn;}
  return pv.map(x=>x+1);
}
for(const size of [7,9,10,7,10,9]) {
  assert.equal(e.set_size(size),1);assert.equal(e.get_size(),size);
  assert.equal(e.get_window_count(),size===7?88:size===9?180:238);
  board.fill(0);put(size-1,1);put(size-1,1);put(size-1,1);
  assert.equal(e.search(0,100,10),size-1);assert.equal(e.get_score(),99999);legalPV(1,size);
  board.fill(0);put(size-1,2);put(size-1,2);put(size-1,2);
  assert.equal(e.search(0,100,8),size-1);legalPV(1,size);
  board.fill(0);put(2,1);put(3,1);
  assert.ok([1,4].includes(e.search(0,100,10)));assert.equal(e.get_score(),99997);legalPV(1,size);
  board.fill(0);for(let c=0;c<size;c++)for(let r=0;r<size;r++)board[c*10+r]=(r+2*c)%4<2?1:2;
  assert.equal(e.search(0,100,100),-1);assert.equal(e.get_score(),0);assert.equal(e.get_proven(),1);
  if(size<10) {
    board.fill(0);board[size*10]=1;assert.equal(e.search(0,100,10),-1);assert.equal(e.get_reason(),-1);
    board.fill(0);board[size]=1;assert.equal(e.search(0,100,10),-1);assert.equal(e.get_reason(),-1);
  }
  board.fill(0);put(Math.floor(size/2),1);put(1,2);put(Math.floor(size/2),1);
  const best=e.search(1,150,60);assert.ok(best>=0&&best<size);assert.ok(e.get_elapsed()<350);
  legalPV(2,size);
  console.log(`PASS: WASM ${size}×${size}, geometry ABI, boundaries, win/block/fork/draw, size-switch cache isolation and legal PV.`);
}
assert.equal(e.set_size(8),0);assert.equal(e.get_size(),9);
e.set_size(10);board.fill(0);put(4,1);put(5,2);put(6,1);
for(const budget of [400,2000,6000]) {
  const best=e.search(1,budget,60);
  assert.ok(best>=0&&best<10);assert.ok(e.get_elapsed()<budget+200);
  console.log(JSON.stringify({size:10,budget,best:best+1,depth:e.get_depth(),nodes:e.get_nodes()>>>0,time:e.get_elapsed().toFixed(1),score:e.get_score(),pv:legalPV(2,10)}));
}
console.log('ALL WASM TESTS PASSED');
