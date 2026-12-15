/*
 * Preview-safe engine. This code is ordinary inline JavaScript, NOT a Blob
 * Worker and NOT eval/new Function. If a viewer blocks workers, use the same
 * embedded WASM in short slices. If its CSP also blocks WASM, use a yielding
 * JavaScript negamax instead. Both paths preserve the current game position.
 */
function createMainThreadEngine() {
  'use strict';
  const wasmBase64 = '__WASM_BASE64__';
  let ex=null,kind='wasm',initPromise=null,lastFailure=null;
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
      proven:!!ex.get_proven(),nodes:ex.get_nodes()>>>0,elapsed:ex.get_elapsed(),
      pv:Array.from(new Int32Array(ex.memory.buffer,ex.get_pv_pointer(),ex.get_pv_length())),turn,engine:'wasm',transport:'main'};
  }
  async function wasmSearch(input,turn,budget,maxDepth,options) {
    const size=options.size||10;
    const started=performance.now(),end=started+Math.max(20,budget);
    let best=null,nodes=0,target=1;
    do {
      assertActive(options);
      // Keep the transposition table, but never hold the UI for the full budget.
      ex.set_size(size);
      new Uint8Array(ex.memory.buffer,ex.get_input_pointer(),100).set(input);
      ex.search(turn-1,Math.max(20,Math.min(40,Math.round(end-performance.now()))),Math.min(target,maxDepth));
      const result={...wasmResult(turn),size};nodes+=result.nodes;
      if(!best||result.depth>=best.depth||result.proven)best=result;
      const update={...best,nodes,elapsed:performance.now()-started};
      if(!options.quiet)options.progress?.(update);
      if(best.proven||best.depth>=maxDepth||performance.now()>=end)break;
      target=Math.min(maxDepth,Math.max(target,best.depth+1));
      await pause();assertActive(options);
    } while(performance.now()<end);
    assertActive(options);
    return {...best,nodes,elapsed:performance.now()-started};
  }
  async function jsSearch(input,turn,budget,maxDepth,options) {
    const size=options.size||10;
    const {order:ORDER,directions:DIRS,windows:WINDOWS,center,capacity}=gravityGeometry(size);
    const b=Array.from(input),h=Array.from({length:size},(_,c)=>{
      let r=0;while(r<size&&b[c*10+r])r++;return r;
    });
    const started=performance.now(),end=started+Math.max(20,budget),MATE=100000;
    let nodes=0,stopped=false,nextYield=started+8,rootBest=ORDER.find(c=>h[c]<size)??-1;
    const table=new Map();
    function winsAt(c,r,s) {
      for(const [dc,dr] of DIRS) {
        let count=1;
        for(const sign of [-1,1])for(let k=1;k<4;k++) {
          const x=c+dc*k*sign,y=r+dr*k*sign;
          if(x<0||x>=size||y<0||y>=size||b[x*10+y]!==s)break;
          count++;
        }
        if(count>=4)return true;
      }
      return false;
    }
    const threats=s=>ORDER.filter(c=>h[c]<size&&winsAt(c,h[c],s));
    function evaluate(s) {
      const weights=[0,2,15,64,12000];let value=0;
      for(const line of WINDOWS) {
        let mine=0,enemy=0;
        for(const i of line){if(b[i]===s)mine++;else if(b[i])enemy++;}
        if(!enemy)value+=weights[mine];if(!mine)value-=weights[enemy];
      }
      for(let c=0;c<size;c++)for(let r=0;r<h[c];r++)value+=(b[c*10+r]===s?1:-1)*(11-Math.abs(center-c)*2);
      return Math.max(-12000,Math.min(12000,value))+5;
    }
    async function visit(depth,alpha,beta,s,ply) {
      nodes++;
      if((nodes&127)===0) {
        assertActive(options);
        if(performance.now()>=end)stopped=true;
        else if(performance.now()>=nextYield){await pause();assertActive(options);nextYield=performance.now()+8;if(performance.now()>=end)stopped=true;}
      }
      if(stopped)return 0;
      const mine=threats(s);
      if(mine.length){if(!ply)rootBest=mine[0];return MATE-ply-1;}
      const enemy=threats(3-s);
      if(enemy.length>1){if(!ply)rootBest=enemy[0];return -MATE+ply+2;}
      let legal=enemy.length?enemy:ORDER.filter(c=>h[c]<size);
      if(!legal.length)return 0;
      const safe=legal.filter(c=>h[c]>=size-1||!winsAt(c,h[c]+1,3-s));
      if(!safe.length){if(!ply)rootBest=legal[0];return -MATE+ply+2;}
      legal=safe;
      if(depth<=0&&enemy.length)depth=1;
      if(depth<=0)return evaluate(s);
      const key=b.join('')+s,old=table.get(key);
      if(old&&old.depth>=depth&&ply) {
        const value=old.score>99888?old.score-ply:old.score<-99888?old.score+ply:old.score;
        if(old.flag===0)return value;
        if(old.flag===1)alpha=Math.max(alpha,value);else beta=Math.min(beta,value);
        if(alpha>=beta)return value;
      }
      if(old&&legal.includes(old.best))legal=[old.best,...legal.filter(c=>c!==old.best)];
      const initialAlpha=alpha,initialBeta=beta;
      let best=-200000,col=legal[0];
      for(const c of legal) {
        const i=c*10+h[c]++;b[i]=s;
        let value;
        try {value=-await visit(depth-1,-beta,-alpha,3-s,ply+1);}
        finally {b[i]=0;h[c]--;}
        if(stopped)return 0;
        if(value>best){best=value;col=c;}
        alpha=Math.max(alpha,value);if(alpha>=beta)break;
      }
      if(!ply)rootBest=col;
      const encoded=best>99888?best+ply:best<-99888?best-ply:best;
      if(table.size>60000)table.clear();
      table.set(key,{depth,score:encoded,best:col,flag:best<=initialAlpha?2:best>=initialBeta?1:0});
      return best;
    }
    const own=threats(turn),enemy=threats(3-turn);
    let result={best:rootBest,score:0,depth:0,reason:own.length?1:enemy.length===1?2:enemy.length>1?3:0,
      proven:false,pv:[],turn,size,engine:'js',transport:'main'};
    const remaining=capacity-h.reduce((a,b)=>a+b,0);
    for(let depth=1;depth<=Math.min(maxDepth,30,Math.max(1,remaining));depth++) {
      assertActive(options);
      const score=await visit(depth,-200000,200000,turn,0);
      if(stopped)break;
      result={...result,best:rootBest,score,depth,proven:Math.abs(score)>99888||rootBest<0||depth>=remaining,pv:rootBest<0?[]:[rootBest]};
      if(result.proven&&score>0&&result.reason!==1)result.reason=5;
      if(!options.quiet)options.progress?.({...result,nodes,elapsed:performance.now()-started});
      if(result.proven||rootBest<0||performance.now()>=end)break;
      await pause();assertActive(options);nextYield=performance.now()+8;
    }
    assertActive(options);
    return {...result,nodes,elapsed:performance.now()-started};
  }
  async function analyze(input,turn,budget,maxDepth=60,options={}) {
    const board=Array.from(input);validateGravityInput(board,turn,options.size||10);
    await ready();assertActive(options);
    if(kind==='wasm') {
      try {return await wasmSearch(board,turn,budget,maxDepth,options);}
      catch(error) {if(error.name==='AbortError')throw error;forceJavaScript(error);}
    }
    return jsSearch(board,turn,budget,maxDepth,options);
  }
  async function opening(budget,options={}) {
    await ready();assertActive(options);
    const size=options.size||10;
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
      const result=await analyze(finalists[i].board,2,Math.max(20,Math.floor(left/(finalists.length-i))),12,{...options,quiet:true});
      nodes+=result.nodes;finalists[i].result=result;
      options.progress?.({depth:result.depth,nodes,elapsed:performance.now()-began,note:'交換後の形勢を検討中',engine:kind,transport:'main'});
    }
    finalists.sort((a,b)=>Math.abs(a.result.score)-Math.abs(b.result.score));
    assertActive(options);
    const best=finalists[0];
    return {...best.result,opening:best.moves,nodes,elapsed:performance.now()-began};
  }
  return {ready,analyze,opening,forceJavaScript,getInfo:()=>({kind,lastFailure})};
}
