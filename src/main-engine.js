/*
 * Preview-safe engine. This code is ordinary inline JavaScript, NOT a Blob
 * Worker and NOT eval/new Function. If a viewer blocks workers, use the same
 * embedded WASM in short slices. If its CSP also blocks WASM, use a yielding
 * JavaScript negamax instead. Both paths preserve the current game position.
 */
function createMainThreadEngine() {
  'use strict';
  const wasmBase64 = '__WASM_BASE64__';
  let ex=null,kind='wasm',initPromise=null,lastFailure=null,jsEngine=null;
  const pause=()=>new Promise(resolve=>setTimeout(resolve,0));
  function assertActive(options) {
    if(options.cancelled?.()) {const error=new Error('Search cancelled');error.name='AbortError';throw error;}
  }
  async function ready() {
    if(!initPromise)initPromise=(async()=>{
      try {
        const data=Uint8Array.from(atob(wasmBase64),c=>c.charCodeAt(0));
        const {instance}=await WebAssembly.instantiate(data,{env:{
          now:()=>performance.now(),progress:()=>{} // publish once per UI slice
        }});
        ex=instance.exports;ex.initialize();
        if(typeof ex.set_size!=='function')throw new Error('Board-size engine ABI missing');
      } catch(error) {forceJavaScript(error);}
      return {kind,lastFailure};
    })();
    return initPromise;
  }
  function forceJavaScript(error) {
    kind='js';ex=null;
    lastFailure=String(error?.message||error||'WebAssembly unavailable').slice(0,500);
  }
  function wasmResult(turn) {
    return {best:ex.get_best(),score:ex.get_score(),depth:ex.get_depth(),reason:ex.get_reason(),
      proven:!!ex.get_proven(),forcedMove:!!ex.get_forced_move?.(),nodes:ex.get_nodes()>>>0,proofNodes:ex.get_proof_nodes?.()||0,certificate:ex.get_certificate?.()===1?'forcing-threat':ex.get_certificate?.()===2?'all-replies-forcing-loss':null,elapsed:ex.get_elapsed(),
      pv:Array.from(new Int32Array(ex.memory.buffer,ex.get_pv_pointer(),ex.get_pv_length())),turn,engine:'wasm',transport:'main'};
  }
  async function wasmSearch(input,turn,budget,maxDepth,options) {
    const size=options.size||9;
    const started=performance.now(),end=started+Math.max(20,budget);
    let best=null,nodes=0,proofNodes=0,target=1;
    do {
      assertActive(options);
      // Keep the transposition table, but never hold the UI for the full budget.
      ex.set_size(size);ex.set_decision_policy?.(1);
      new Uint8Array(ex.memory.buffer,ex.get_input_pointer(),100).set(input);
      ex.search(turn-1,Math.max(20,Math.min(40,Math.round(end-performance.now()))),Math.min(target,maxDepth));
      const result={...wasmResult(turn),size};nodes+=result.nodes;proofNodes+=result.proofNodes;
      if(!best||result.depth>=best.depth||result.proven)best=result;
      const update={...best,nodes,proofNodes,elapsed:performance.now()-started};
      if(!options.quiet)options.progress?.(update);
      if(best.proven||best.forcedMove||best.depth>=maxDepth||performance.now()>=end)break;
      target=Math.min(maxDepth,Math.max(target,best.depth+1));
      await pause();assertActive(options);
    } while(performance.now()<end);
    assertActive(options);
    return {...best,nodes,proofNodes,elapsed:performance.now()-started};
  }
  async function jsSearch(input,turn,budget,maxDepth,options) {
    if(!jsEngine||options.fresh)jsEngine=createStrongJavaScriptEngine();
    const result=await jsEngine.search(input,turn,budget,maxDepth,{...options,quickDecisions:!options.deep,ignoreProofs:!!options.fresh});
    return {...result,transport:'main'};
  }
  async function analyze(input,turn,budget,maxDepth=60,options={}) {
    const board=Array.from(input);validateGravityInput(board,turn,options.size||9);
    await ready();assertActive(options);
    if(kind==='wasm'&&options.size!==7&&!options.resumable) {
      try {return await wasmSearch(board,turn,budget,maxDepth,options);}
      catch(error) {if(error.name==='AbortError')throw error;forceJavaScript(error);}
    }
    return jsSearch(board,turn,budget,maxDepth,options);
  }
  async function opening(budget,options={}) {
    await ready();assertActive(options);
    const size=options.size||9;
    const began=performance.now(),first=gravityOpeningFirst(size);
    const cols=gravityOpeningColumns(size,budget),candidates=[];
    let nodes=0;
    const shallow=Math.max(20,Math.floor(budget*.32/(cols.length*cols.length)));
    for(const second of cols)for(const third of cols) {
      assertActive(options);
      const board=Array(100).fill(0),h=Array(size).fill(0);
      for(const [c,s] of [[first,1],[second,2],[third,1]])board[c*10+h[c]++]=s;
      const result=await analyze(board,2,shallow,5,{...options,quiet:true});nodes+=result.nodes;
      candidates.push({moves:[first,second,third],board,result});
      if(candidates.length%4===0)options.progress?.({depth:result.depth,nodes,elapsed:performance.now()-began,note:'開局のバランスを比較中',engine:kind,transport:'main'});
      await pause();assertActive(options);
    }
    candidates.sort((a,b)=>Math.abs(a.result.score)-Math.abs(b.result.score));
    const finalists=candidates.slice(0,5);
    for(let i=0;i<finalists.length;i++) {
      assertActive(options);
      const left=Math.max(80,budget-(performance.now()-began));
      const result=await analyze(finalists[i].board,2,Math.max(20,Math.floor(left/(finalists.length-i))),budget>=4000?32:budget>=1200?18:12,{...options,quiet:true});
      nodes+=result.nodes;finalists[i].result=result;
      options.progress?.({depth:result.depth,nodes,elapsed:performance.now()-began,note:'交換後の形勢を検討中',engine:kind,transport:'main'});
    }
    finalists.sort((a,b)=>Math.abs(a.result.score)-Math.abs(b.result.score));
    assertActive(options);
    const best=finalists[0];
    return {...best.result,opening:best.moves,nodes,elapsed:performance.now()-began};
  }
  return {ready,analyze,opening,forceJavaScript,getInfo:()=>({kind,lastFailure,js:jsEngine?.info()||null})};
}
