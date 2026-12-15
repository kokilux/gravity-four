'use strict';
/* This worker and the WASM binary are embedded in the offline HTML file. */
let exports, activeJob = null, engineKind = 'wasm';
const ready = (async () => {
  try {
    const data = Uint8Array.from(atob('__WASM_BASE64__'), c => c.charCodeAt(0));
    const {instance} = await WebAssembly.instantiate(data, {env: {
      now: () => performance.now(),
      progress: (depth, score, best, nodes, elapsed) => {
        if (activeJob && !activeJob.quiet) {
          const pv = Array.from(new Int32Array(exports.memory.buffer, exports.get_pv_pointer(), exports.get_pv_length()));
          postMessage({type: 'progress', id: activeJob.id, depth, score, best, nodes: nodes >>> 0, elapsed, pv, engine: engineKind});
        }
      }
    }});
    exports = instance.exports;
    exports.initialize();
    if(typeof exports.set_size!=='function')throw new Error('Board-size engine ABI missing');
  } catch (error) {
    engineKind = 'js';
    console.warn('WebAssembly unavailable; using the slower compatibility engine.', error);
  }
  postMessage({type: 'ready', engine: engineKind});
})();

function analyze(board, turn, budget, maxDepth = 50) {
  const size=activeJob?.size||10;validateGravityInput(board,turn,size);
  if (engineKind === 'wasm') {
    exports.set_size(size);
    new Uint8Array(exports.memory.buffer, exports.get_input_pointer(), 100).set(board);
    exports.search(turn - 1, Math.round(budget), maxDepth);
    return {
      best: exports.get_best(), score: exports.get_score(), depth: exports.get_depth(),
      reason: exports.get_reason(), proven: !!exports.get_proven(),
      nodes: exports.get_nodes() >>> 0, elapsed: exports.get_elapsed(),
      pv: Array.from(new Int32Array(exports.memory.buffer, exports.get_pv_pointer(), exports.get_pv_length())),
      turn, size, engine: engineKind
    };
  }
  return compatibilitySearch(board, turn, budget, maxDepth);
}

/* Offline compatibility path. Full-strength play uses the C/WASM engine. */
function compatibilitySearch(input, turn, budget, maxDepth) {
  const size=activeJob?.size||10;
  const {order,directions,windows,center,capacity}=gravityGeometry(size);
  const b=Array.from(input), h=Array.from({length:size},(_,c)=>{
    let r=0; while(r<size&&b[c*10+r])r++; return r;
  });
  const started=performance.now(), until=started+Math.max(20,budget), MATE=100000;
  let nodes=0, stopped=false, rootBest=order.find(c=>h[c]<size) ?? -1;
  const table=new Map();
  function winsAt(c,r,s) {
    for(const [dc,dr] of directions) {
      let count=1;
      for(const sign of [-1,1]) for(let k=1;k<4;k++) {
        const x=c+dc*k*sign,y=r+dr*k*sign;
        if(x<0||x>=size||y<0||y>=size||b[x*10+y]!==s)break;
        count++;
      }
      if(count>=4)return true;
    }
    return false;
  }
  function threats(s) {return order.filter(c=>h[c]<size&&winsAt(c,h[c],s));}
  function evaluation(s) {
    const v=[0,2,15,64,12000]; let total=0;
    for(const line of windows) {
      let a=0,d=0; for(const i of line){if(b[i]===s)a++;else if(b[i])d++;}
      if(!d)total+=v[a]; if(!a)total-=v[d];
    }
    for(let c=0;c<size;c++)for(let r=0;r<h[c];r++)total+=(b[c*10+r]===s?1:-1)*(11-Math.abs(center-c)*2);
    return Math.max(-12000,Math.min(12000,total))+5;
  }
  function search(depth,alpha,beta,s,ply) {
    nodes++; if((nodes&255)===0&&performance.now()>=until)stopped=true;
    if(stopped)return 0;
    const mine=threats(s); if(mine.length){if(!ply)rootBest=mine[0];return MATE-ply-1;}
    const other=threats(3-s); if(other.length>1){if(!ply)rootBest=other[0];return -MATE+ply+2;}
    let legal=other.length?other:order.filter(c=>h[c]<size);
    if(!legal.length)return 0;
    const safe=legal.filter(c=>h[c]>=size-1||!winsAt(c,h[c]+1,3-s));
    if(!safe.length){if(!ply)rootBest=legal[0];return -MATE+ply+2;}
    legal=safe;
    if(depth<=0&&other.length)depth=1;
    if(depth<=0)return evaluation(s);
    const key=b.join('')+s, old=table.get(key);
    if(old&&old.depth>=depth&&ply){
      const val=old.score>99888?old.score-ply:old.score < -99888?old.score+ply:old.score;
      if(old.flag===0)return val;
      if(old.flag===1)alpha=Math.max(alpha,val); else beta=Math.min(beta,val);
      if(alpha>=beta)return val;
    }
    const a0=alpha,b0=beta;
    if(old&&legal.includes(old.best))legal=[old.best,...legal.filter(c=>c!==old.best)];
    let best=-200000, col=legal[0];
    for(const c of legal) {
      const i=c*10+h[c]++; b[i]=s;
      const val=-search(depth-1,-beta,-alpha,3-s,ply+1);
      b[i]=0;h[c]--; if(stopped)return 0;
      if(val>best){best=val;col=c;}
      alpha=Math.max(alpha,val); if(alpha>=beta)break;
    }
    if(!ply)rootBest=col;
    const encoded=best>99888?best+ply:best < -99888?best-ply:best;
    if(table.size>90000)table.clear();
    table.set(key,{depth,score:encoded,best:col,flag:best<=a0?2:best>=b0?1:0});
    return best;
  }
  const own=threats(turn), enemy=threats(3-turn);
  let result={best:rootBest,score:0,depth:0,reason:own.length?1:enemy.length===1?2:enemy.length>1?3:0,proven:false,pv:[],turn,size,engine:'js'};
  const remaining=capacity-h.reduce((a,b)=>a+b,0);
  for(let depth=1;depth<=Math.min(maxDepth,16,Math.max(1,remaining));depth++) {
    const score=search(depth,-200000,200000,turn,0);
    if(stopped)break;
    result={...result,best:rootBest,score,depth,proven:Math.abs(score)>99888||rootBest<0||depth>=remaining,pv:rootBest<0?[]:[rootBest]};
    if(activeJob&&!activeJob.quiet)postMessage({type:'progress',id:activeJob.id,...result,nodes,elapsed:performance.now()-started});
    if(result.proven||rootBest<0||performance.now()>=until)break;
  }
  return {...result,nodes,elapsed:performance.now()-started};
}

async function chooseOpening(budget) {
  const began=performance.now();
  const size=activeJob?.size||10;
  const first=gravityOpeningFirst(size);
  const cols=gravityOpeningColumns(size,budget);
  const candidates=[];
  let totalNodes=0;
  const shallowBudget=Math.max(20,Math.floor(budget*0.32/(cols.length*cols.length)));
  for(const second of cols) for(const third of cols) {
    const board=new Uint8Array(100), heights=new Uint8Array(size);
    for(const [col,color] of [[first,1],[second,2],[third,1]])board[col*10+heights[col]++]=color;
    const result=analyze(board,2,shallowBudget,5);
    totalNodes+=result.nodes;
    candidates.push({moves:[first,second,third],board,result});
    if(candidates.length%6===0)postMessage({type:'progress',id:activeJob.id,depth:result.depth,nodes:totalNodes,elapsed:performance.now()-began,note:'開局のバランスを比較中',engine:engineKind});
  }
  candidates.sort((a,b)=>Math.abs(a.result.score)-Math.abs(b.result.score));
  const finalists=candidates.slice(0,5);
  for(let i=0;i<finalists.length;i++) {
    const remaining=Math.max(80,budget-(performance.now()-began));
    const res=analyze(finalists[i].board,2,Math.max(20,Math.floor(remaining/(finalists.length-i))),12);
    totalNodes+=res.nodes; finalists[i].result=res;
    postMessage({type:'progress',id:activeJob.id,depth:res.depth,nodes:totalNodes,elapsed:performance.now()-began,note:'交換後の形勢を検討中',engine:engineKind});
  }
  finalists.sort((a,b)=>Math.abs(a.result.score)-Math.abs(b.result.score));
  const picked=finalists[0];
  return {...picked.result,opening:picked.moves,nodes:totalNodes,elapsed:performance.now()-began};
}

onmessage=async ({data}) => {
  await ready;
  activeJob={id:data.id,quiet:data.mode==='opening',size:data.size||10};
  try {
    const result=data.mode==='opening'
      ? await chooseOpening(data.budget)
      : analyze(data.board,data.turn,data.budget,data.maxDepth||60);
    postMessage({type:'result',id:data.id,...result});
  } catch(error) {
    postMessage({type:'error',id:data.id,message:String(error.message||error)});
  }
  activeJob=null;
};
