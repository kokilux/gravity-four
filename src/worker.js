'use strict';
/* This worker and the WASM binary are embedded in the offline HTML file. */
let exports, activeJob = null, engineKind = 'wasm', jsEngine=null;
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
    console.warn('WebAssembly unavailable; using the optimized JavaScript engine.', error);
  }
  postMessage({type: 'ready', engine: engineKind});
})();

async function analyze(board, turn, budget, maxDepth = 100) {
  const size=activeJob?.size||9;validateGravityInput(board,turn,size);
  // The bundled WASM binary predates the 6-row geometry. JS handles that
  // size until a new binary is built; 9×9 keeps the fast WASM path.
  if (engineKind === 'wasm' && size===9 && !activeJob?.resumable) {
    exports.set_size(size);exports.set_decision_policy?.(1);
    new Uint8Array(exports.memory.buffer, exports.get_input_pointer(), 100).set(board);
    exports.search(turn - 1, Math.round(budget), maxDepth);
    return {
      best: exports.get_best(), score: exports.get_score(), depth: exports.get_depth(),
      reason: exports.get_reason(), proven: !!exports.get_proven(),forcedMove:!!exports.get_forced_move?.(),
      nodes: exports.get_nodes() >>> 0, proofNodes:exports.get_proof_nodes?.()||0,certificate:exports.get_certificate?.()===1?'forcing-threat':exports.get_certificate?.()===2?'all-replies-forcing-loss':null,elapsed: exports.get_elapsed(),
      pv: Array.from(new Int32Array(exports.memory.buffer, exports.get_pv_pointer(), exports.get_pv_length())),
      turn, size, engine: engineKind
    };
  }
  if(!jsEngine||activeJob?.fresh)jsEngine=createStrongJavaScriptEngine();
  const job=activeJob;
  return jsEngine.search(board,turn,budget,maxDepth,{size,quickDecisions:true,quiet:job.quiet,resumable:job.resumable,resume:job.resume,provenPositions:job.provenPositions,ignoreProofs:job.fresh,
    proofBatch:proofs=>{if(activeJob===job)postMessage({type:'proofs',id:job.id,proofs});},
    progress:data=>{if(activeJob===job)postMessage({type:'progress',id:job.id,...data});}});
}

async function chooseOpening(budget) {
  const began=performance.now();
  const size=activeJob?.size||9;
  const first=gravityOpeningFirst(size);
  const cols=gravityOpeningColumns(size,budget);
  const candidates=[];
  let totalNodes=0;
  const shallowBudget=Math.max(20,Math.floor(budget*0.32/(cols.length*cols.length)));
  for(const second of cols) for(const third of cols) {
    const board=new Uint8Array(100), heights=new Uint8Array(size);
    for(const [col,color] of [[first,1],[second,2],[third,1]])board[col*10+heights[col]++]=color;
    const result=await analyze(board,2,shallowBudget,5);
    totalNodes+=result.nodes;
    candidates.push({moves:[first,second,third],board,result});
    if(candidates.length%6===0)postMessage({type:'progress',id:activeJob.id,depth:result.depth,nodes:totalNodes,elapsed:performance.now()-began,note:'開局のバランスを比較中',engine:engineKind});
  }
  candidates.sort((a,b)=>Math.abs(a.result.score)-Math.abs(b.result.score));
  const finalists=candidates.slice(0,5);
  for(let i=0;i<finalists.length;i++) {
    const remaining=Math.max(80,budget-(performance.now()-began));
    const res=await analyze(finalists[i].board,2,Math.max(20,Math.floor(remaining/(finalists.length-i))),budget>=4000?32:budget>=1200?18:12);
    totalNodes+=res.nodes; finalists[i].result=res;
    postMessage({type:'progress',id:activeJob.id,depth:res.depth,nodes:totalNodes,elapsed:performance.now()-began,note:'交換後の形勢を検討中',engine:engineKind});
  }
  finalists.sort((a,b)=>Math.abs(a.result.score)-Math.abs(b.result.score));
  const picked=finalists[0];
  return {...picked.result,opening:picked.moves,nodes:totalNodes,elapsed:performance.now()-began};
}

onmessage=async ({data}) => {
  await ready;
  activeJob={id:data.id,quiet:data.mode==='opening',size:data.size||9,resumable:!!data.resumable,resume:data.resume,provenPositions:data.provenPositions,fresh:!!data.fresh};
  try {
    const result=data.mode==='opening'
      ? await chooseOpening(data.budget)
      : await analyze(data.board,data.turn,data.budget,data.maxDepth||90);
    postMessage({type:'result',id:data.id,...result});
  } catch(error) {
    postMessage({type:'error',id:data.id,message:String(error.message||error)});
  }
  activeJob=null;
};
