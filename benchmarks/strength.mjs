/* Reproducible comparisons against the actual delivered v1.1 JS engine.
 * Same board, same per-move budget; also reverse colors at fixed openings.
 * These measurements are NOT an Elo estimate or a proof against humans.
 */
import fs from 'node:fs';import vm from 'node:vm';import {performance} from 'node:perf_hooks';
const root=new URL('../',import.meta.url),read=p=>fs.readFileSync(new URL(p,root),'utf8');
const globals={performance,setTimeout,console,Map,Uint8Array,Uint32Array,Int8Array,Int16Array,Int32Array,atob,WebAssembly};
async function oldEngine(){const ctx=vm.createContext({...globals});vm.runInContext(read('benchmarks/baseline-v1.1/geometry.js')+'\n'+read('benchmarks/baseline-v1.1/main-engine.js'),ctx);const engine=vm.runInContext('createMainThreadEngine()',ctx);await engine.ready();engine.forceJavaScript('JS comparison');return {search:(b,s,t,n)=>engine.analyze(b,s,t,100,{size:n})};}
function newEngine(){const ctx=vm.createContext({...globals});vm.runInContext(read('src/geometry.js')+'\n'+read('src/strong-js.js'),ctx);const engine=vm.runInContext('createStrongJavaScriptEngine()',ctx);return {search:(b,s,t,n)=>engine.search(b,s,t,100,{size:n})};}
const dirs=[[1,0],[0,1],[1,1],[1,-1]];
function win(b,c,r,s,n){for(const [dc,dr] of dirs){let count=1;for(const sign of [-1,1])for(let k=1;k<4;k++){const x=c+sign*k*dc,y=r+sign*k*dr;if(x<0||x>=n||y<0||y>=n||b[x*10+y]!==s)break;count++;}if(count>=4)return true;}return false;}
const report={version:'1.2.0',size:9,environment:`Node ${process.version}`,throughput:[],selfPlay:[],summary:{}};
{
 const b=Array(100).fill(0);b[40]=1;b[50]=2;b[41]=1;
 for(const budget of [600,6000]){
  const old=await oldEngine(),strong=newEngine();
  const a=await old.search(b,2,budget,9),c=await strong.search(b,2,budget,9);
  const result={budget,old:{depth:a.depth,nodes:a.nodes,elapsed:a.elapsed,best:a.best+1},new:{depth:c.depth,nodes:c.nodes,elapsed:c.elapsed,best:c.best+1},ratio:(c.nodes/c.elapsed)/(a.nodes/a.elapsed)};
  report.throughput.push(result);console.log('SAME-BUDGET JS',JSON.stringify(result));
 }
 // The requested 30-second strongest budget, in the CSP-safe JS path.
 const engine=newEngine(),r=await engine.search(b,2,30000,9);
 report.max30={depth:r.depth,nodes:r.nodes,elapsed:r.elapsed,best:r.best+1,proven:r.proven,score:r.score};console.log('MAX 30',JSON.stringify(report.max30));
}
const openings=[[4,4,4],[4,5,4],[3,4,5],[4,4,5]];
for(const opening of openings)for(const strongColor of [1,2]) {
 const old=await oldEngine(),strong=newEngine(),b=Array(100).fill(0),h=Array(9).fill(0),moves=[];
 for(let k=0;k<3;k++){const c=opening[k],s=k%2?2:1;b[c*10+h[c]++]=s;moves.push(c+1);}
 let turn=2,winner=0;
 while(moves.length<81){
  const engine=turn===strongColor?strong:old,r=await engine.search(b,turn,100,9),c=r.best;
  if(c<0||c>=9||h[c]>=9)throw new Error('Illegal comparison move');
  const row=h[c]++;b[c*10+row]=turn;moves.push(c+1);if(win(b,c,row,turn,9)){winner=turn;break;}turn=3-turn;
 }
 const outcome=winner===0?'draw':winner===strongColor?'new-win':'old-win';
 const game={opening:opening.map(c=>c+1),strongColor,budget:100,winner,outcome,moves};report.selfPlay.push(game);console.log('SELF PLAY',JSON.stringify(game));
}
report.summary={newWins:report.selfPlay.filter(x=>x.outcome==='new-win').length,oldWins:report.selfPlay.filter(x=>x.outcome==='old-win').length,draws:report.selfPlay.filter(x=>x.outcome==='draw').length};
fs.writeFileSync(new URL('benchmarks/strength-results.json',root),JSON.stringify(report,null,2)+'\n');console.log('SUMMARY',JSON.stringify(report.summary));
