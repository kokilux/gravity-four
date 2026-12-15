import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
const root=new URL('../',import.meta.url);
const ctx=vm.createContext({performance,setTimeout,console,Map,Uint8Array,Uint32Array,Int8Array,Int16Array,Int32Array});
vm.runInContext(fs.readFileSync(new URL('src/geometry.js',root),'utf8')+'\n'+fs.readFileSync(new URL('src/strong-js.js',root),'utf8'),ctx);
const engine=vm.runInContext('createStrongJavaScriptEngine()',ctx);
{
  const symmetric=Array(100).fill(0);
  for(let r=0;r<4;r++)symmetric[4*10+r]=r%2+1;
  const searched=await engine.search(symmetric,1,250,3,{size:9,tactical:false,quickDecisions:true,resumable:true});
  assert.ok(searched.best<=4,'symmetric root searches one representative of columns 4 and 6');
  assert.equal(!!searched.forcedMove,false,'a reflected alternative is not called the sole legal move');
  assert.equal(searched.moveScores.length,9,'every legal column has a separate evaluation');
  assert.ok(searched.moveScores.every(move=>Number.isFinite(move.score)));
  const mirrored=new Map(searched.moveScores.map(move=>[move.column,move]));
  assert.equal(mirrored.get(3).score,mirrored.get(5).score,'symmetric moves share equivalent evaluations');
  assert.equal(mirrored.get(3).depth,mirrored.get(5).depth,'symmetric moves share a depth');
  const previous={...searched,moveScores:searched.moveScores.map(move=>
    [3,5].includes(move.column)?{column:move.column,score:-48,depth:13,proven:false}:move)};
  assert.ok(previous.checkpoint);
  const continued=await vm.runInContext('createStrongJavaScriptEngine()',ctx).search(symmetric,1,60,Math.max(14,searched.depth+1),
    {size:9,resumable:true,tactical:false,resume:previous});
  const continuedMoves=new Map(continued.moveScores.map(move=>[move.column,move]));
  assert.ok(continuedMoves.get(3).depth>=13&&continuedMoves.get(5).depth>=13,'resuming retains completed scores for other candidates');
  assert.equal(continuedMoves.get(3).score,continuedMoves.get(5).score);
  assert.equal(continued.resumedFrom,searched.depth,'the root also resumes from its checkpoint');
}
{
  const board=Array(100).fill(0);for(let r=0;r<5;r++)board[4*10+r]=r%2?2:1;
  let initial;
  await engine.search(board,2,100,7,{size:9,resumable:true,tactical:false,progress:data=>{initial||=data;}});
  assert.equal(initial.moveScores.length,9,'candidate values are available before a long root search finishes');
  assert.ok(initial.moveScores.every(move=>Number.isFinite(move.score)));
  const byColumn=new Map(initial.moveScores.map(move=>[move.column,move]));
  assert.deepEqual([byColumn.get(3).score,byColumn.get(3).depth],
    [byColumn.get(5).score,byColumn.get(5).depth],'the attached center-stack board is mirror-symmetric');
}
{
  const board=Array(100).fill(0);for(let r=0;r<3;r++)board[2*10+r]=2;
  const searched=await engine.search(board,1,150,4,{size:7,tactical:false});
  const byColumn=new Map(searched.moveScores.map(move=>[move.column,move]));
  assert.equal(byColumn.get(2).proven,false,'the blocking move is not a proven loss');
  for(const c of [0,1,3,4,5,6]){
    assert.equal(byColumn.get(c).proven,true,'ignoring the threat is a proven loss');
    assert.equal(byColumn.get(c).score,-99998);
  }
}
// Screenshot regression: red's column 2 and then blue's column 2 were both
// incorrectly saved as +99997 despite no forced win within three plies.
{
  const rows=['..C.OCO..','..C.CO...','....OC...','....CO...','....OO...','....CO...','.....C...'];
  const board=Array(100).fill(0);rows.forEach((row,r)=>[...row].forEach((stone,c)=>board[c*10+r]=stone==='O'?1:stone==='C'?2:0));
  const check=vm.runInContext('gravityShortMateClaim',ctx);
  assert.equal(check(board,1,9,99997,1),false);
  board[10]=1;assert.equal(check(board,2,9,99997,1),false);
  const engine2=vm.runInContext('createStrongJavaScriptEngine()',ctx);
  const claimedChild=board.slice();claimedChild[11]=2;
  const packed=Array.from({length:9},(_,c)=>claimedChild.slice(c*10,c*10+9).join('')).join('');
  const claim=await engine2.search(board,2,150,5,{size:9,resumable:true,provenPositions:[{size:9,turn:1,board:packed,outcome:-1,best:1}]});
  assert.notEqual(claim.score,99997,'an imported outcome does not claim an unsupported three-ply mate');
  if(claim.proven)assert.equal(claim.score,99889,'an inherited win has unknown distance');
}
const dirs=[[1,0],[0,1],[1,1],[1,-1]];
function win(b,c,r,s,n){for(const [dc,dr] of dirs){let count=1;for(const sign of [-1,1])for(let k=1;k<4;k++){const x=c+sign*k*dc,y=r+sign*k*dr;if(x<0||x>=n||y<0||y>=(n===7?6:n)||b[x*10+y]!==s)break;count++;}if(count>=4)return true;}return false;}
function heights(b,n){return Array.from({length:n},(_,c)=>{let r=0;while(r<(n===7?6:n)&&b[c*10+r])r++;return r;});}
function winningMoves(b,h,s,n){return h.map((r,c)=>r<(n===7?6:n)&&win(b,c,r,s,n)?c:-1).filter(c=>c>=0);}
function exact(b,h,s,n,alpha=-2,beta=2){
  let best=-2,moved=false;
  for(let c=0;c<n;c++)if(h[c]<(n===7?6:n)){moved=true;const r=h[c]++,i=c*10+r;b[i]=s;let score=win(b,c,r,s,n)?1:-exact(b,h,3-s,n,-beta,-alpha);b[i]=0;h[c]--;best=Math.max(best,score);alpha=Math.max(alpha,score);if(alpha>=beta)break;}
  return moved?best:0;
}
// Independently verify the forcing certificate against EVERY legal defender
// response, rather than assuming the defender picks the suggested PV.
function verifyForcing(b,h,s,n,limit,rootMove=null) {
  if(limit<1)return false;
  const own=winningMoves(b,h,s,n);if(own.length)return rootMove===null||own.includes(rootMove);
  if(limit<3)return false;
  for(const c of rootMove===null?Array.from({length:n},(_,i)=>i):[rootMove])if(h[c]<(n===7?6:n)){
    const r=h[c]++,i=c*10+r;b[i]=s;
    let all=true,forcing=winningMoves(b,h,s,n).length>0;
    if(forcing)for(let dc=0;dc<n;dc++)if(h[dc]<n){const dr=h[dc]++,di=dc*10+dr;b[di]=3-s;
      const defenseWin=win(b,dc,dr,3-s,n),answer=!defenseWin&&verifyForcing(b,h,s,n,limit-2);
      b[di]=0;h[dc]--;if(!answer){all=false;break;}}
    b[i]=0;h[c]--;if(forcing&&all)return true;
  }
  return false;
}
let seed=6149;function rand(n){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)%n;}
let certificates=0;
for(const size of [7,9]) {
  function fresh(){return Array(100).fill(0);}function put(b,c,s){let r=0;while(b[c*10+r])r++;b[c*10+r]=s;}
  let b=fresh();put(b,size-1,1);put(b,size-1,1);put(b,size-1,1);
  let r=await engine.search(b,1,100,100,{size});assert.equal(r.best,size-1);assert.equal(r.score,99999);
  b=fresh();put(b,size-1,2);put(b,size-1,2);put(b,size-1,2);r=await engine.search(b,1,100,100,{size});assert.equal(r.best,size-1);
  b=fresh();put(b,2,1);put(b,3,1);r=await engine.search(b,1,100,100,{size});assert.ok([1,4].includes(r.best));assert.equal(r.score,99997);assert.equal(r.certificate,'forcing-threat');assert.ok(verifyForcing(b,heights(b,size),1,size,3,r.best));
  for(let trial=0;trial<80;trial++) {
    b=fresh();for(let c=0;c<size;c++)for(let y=0;y<(size===7?6:size);y++)b[c*10+y]=(y+2*c+trial)%4<2?1:2;
    let h=heights(b,size),empties=4+trial%5;
    for(let k=0;k<empties;k++){let c;do{c=rand(size);}while(!h[c]);b[c*10+--h[c]]=0;}
    const side=1+trial%2,original=b.slice(),expected=exact(b,h,side,size);
    r=await engine.search(b,side,200,100,{size});assert.deepEqual(b,original);assert.ok(r.proven,'Small endgame must be solved');assert.equal(Math.sign(r.score)||0,expected||0);
    const y=h[r.best]++;b[r.best*10+y]=side;const chosen=win(b,r.best,y,side,size)?1:-exact(b,h,3-side,size);h[r.best]--;b[r.best*10+y]=0;assert.equal(chosen||0,expected||0);
    if(r.certificate==='forcing-threat'){assert.ok(verifyForcing(b,h,side,size,100000-r.score,r.best));certificates++;}
  }
  // Random legal middlegames: if a non-losing immediate move exists, do not
  // permit the opponent to win next turn. Verify every reported forcing win.
  for(let trial=0;trial<60;trial++) {
    b=fresh();let h=heights(b,size),side=1;
    for(let m=0;m<12+rand(20);m++) {
      const legal=h.map((x,c)=>x<(size===7?6:size)?c:-1).filter(c=>c>=0),c=legal[rand(legal.length)],y=h[c];
      if(win(b,c,y,side,size))break;b[c*10+y]=side;h[c]++;side=3-side;
    }
    const original=b.slice(),mine=winningMoves(b,h,side,size);let safe=[];
    for(let c=0;c<size;c++)if(h[c]<(size===7?6:size)){const y=h[c]++,i=c*10+y;b[i]=side;if(win(b,c,y,side,size)||!winningMoves(b,h,3-side,size).length)safe.push(c);b[i]=0;h[c]--;}
    r=await engine.search(b,side,35,100,{size});assert.deepEqual(b,original);assert.ok(r.best>=0&&r.best<size&&h[r.best]<size);
    if(mine.length)assert.ok(mine.includes(r.best));else if(safe.length)assert.ok(safe.includes(r.best));
    if(r.certificate==='forcing-threat'){assert.ok(verifyForcing(b,h,side,size,100000-r.score,r.best));certificates++;}
    // The reported PV must consist entirely of real, non-full columns.
    const copy=b.slice(),hh=h.slice();let turn=side;
    for(const c of r.pv){assert.ok(c>=0&&c<size&&hh[c]<(size===7?6:size));copy[c*10+hh[c]++]=turn;turn=3-turn;}
  }
  console.log(`PASS: strong JS ${size}×${size===7?6:size}: tactics, 80 exact endgames, 60 legal middlegames, immediate safety, legal PV and forcing certificates`);
}
// Longer certificates discovered independently by the native engine.
for(const fixture of JSON.parse(fs.readFileSync(new URL('benchmarks/tactical-cases.json',root),'utf8'))) {
  const board=fixture.board.slice(),h=heights(board,9),result=await engine.search(board,fixture.turn,200,100,{size:9});
  assert.ok(result.proven&&result.score>99888);assert.ok(verifyForcing(board,h,fixture.turn,9,100000-result.score,result.best));certificates++;
}
console.log('PASS: independently verified 7- and 9-ply forcing wins against every defender reply');

// No 30-second lockup: timer events run, and cancellation settles promptly.
{
  const board=Array(100).fill(0);board[40]=1;board[50]=2;board[41]=1;
  let cancel=false,ticks=0;const timer=setInterval(()=>ticks++,10),start=performance.now();
  const task=engine.search(board,2,30000,100,{size:9,cancelled:()=>cancel});
  setTimeout(()=>{cancel=true;},120);await assert.rejects(task,error=>error.name==='AbortError');clearInterval(timer);
  assert.ok(ticks>=3);assert.ok(performance.now()-start<400);
  console.log('PASS: strong JS yields and cancels without blocking the UI');
}
console.log(`ALL STRONG JS TESTS PASSED; ${certificates} independent forcing-certificate verifications`);
