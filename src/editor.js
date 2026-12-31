/* Standalone position editor controller. A draft is never the live match.
 * Search receives an immutable snapshot, selected side, depth and time limit.
 * Invalid/floating or already-finished boards are rejected before dispatch.
 */
function createPositionEditor(config) {
  'use strict';
  const $=id=>document.getElementById(id),clone=value=>JSON.parse(JSON.stringify(value));
  const syncOrigin=document.body?.dataset.analysisApi;
  const sameOriginAnalysis=typeof fetch==='function'&&!document.body?.hasAttribute('data-browser-only');
  const SYNC_KEY='gravity-four-analysis-sync-key-v1';
  let syncKey='';
  if(syncOrigin)try{syncKey=localStorage.getItem(SYNC_KEY)||'';}catch{/* This session can still connect. */}
  const sharedAnalysis=()=>sameOriginAnalysis||Boolean(syncOrigin&&syncKey);
  const syncStatus=message=>{$('editor-sync-status').textContent=message;};
  async function analysisRequest(path,options={},key=syncKey){
    if(!syncOrigin)return fetch(path,options);
    const headers=new Headers(options.headers);
    headers.set('Authorization','Bearer '+key);
    const response=await fetch(syncOrigin+path,{...options,headers,redirect:'error',credentials:'omit'});
    if(response.status===401&&key===syncKey)syncStatus('同期キーを確認して、接続し直してください。');
    return response;
  }
  function reportSyncFailure(){
    if(syncOrigin)syncStatus('共有データに保存できませんでした。');
  }
  const COLORS={1:{name:'オレンジ',hex:'#ff8258',rgb:'255,130,88'},2:{name:'シアン',hex:'#64d6df',rgb:'100,214,223'}};
  const WORKSPACES_KEY='gravity-four-analysis-tabs-v2',CACHE_KEY='gravity-four-analysis-cache-v2';
  const MAX_TABS=12,MAX_CACHE=240,TIME_LIMITS=[1,5,15,30,60,120,300,600,1800,3600];
  let state={size:9,board:Array(100).fill(0),turn:1,brush:1,depth:14,timeLimit:30,autoPlay:false,result:null,progress:null,running:false,message:''};
  let active=false,initialized=false,revision=0,history=[],redoHistory=[],cells=[],clockTimer=null,searchStarted=0,preparing=false;
  let lastCheckpoint=null,nextSyncAt=0,progressDetails='';
  const limit=(value,min,max)=>Math.max(min,Math.min(max,Math.round(Number(value)||min)));
  const durationLabel=seconds=>seconds>=120?seconds/60+'分':seconds+'秒';
  let tabs=[],currentId=1,nextId=2,cache=[];
  const verifiedProofCache=new Map();
  const manualMarks=new Map();
  let manualSaving=false,manualMessage='';
  const ignoredSharedKeys=new Set();
  const rejectedMoves=new Set();
  let legacyExport=null;
  const positionKey=(board=state.board,size=state.size,turn=state.turn)=>size+':'+turn+':'+Array.from({length:size},(_,c)=>board.slice(c*10,c*10+gravityHeight(size)).join('')).join('');
  const mirrorKey=key=>{const [size,turn,packed]=key.split(':'),rows=gravityHeight(Number(size));return size+':'+turn+':'+Array.from({length:Number(size)},(_,c)=>packed.slice((size-1-c)*rows,(size-c)*rows)).join('');};
  const mirrorEntry=(entry,key,size)=>entry.key===key?entry:{...entry,key,result:{...entry.result,best:size-1-entry.result.best,pv:entry.result.pv?.map(c=>size-1-c),moveScores:entry.result.moveScores?.map(move=>({...move,column:size-1-move.column,
    ...(Number.isInteger(move.reply)?{reply:size-1-move.reply}:{})}))}};
  function mergeScores(key,size,...lists){
    const packed=key.split(':')[2],symmetric=mirrorKey(key)===key,rows=gravityHeight(size),moves=new Map();
    for(const list of lists)for(const move of list||[]){
      const c=move?.column;
      if(!Number.isInteger(c)||c<0||c>=size||packed?.[c*rows+rows-1]!=='0'||
        !(move.score===null||Number.isFinite(move.score))||!Number.isInteger(move.depth)||move.depth<0)continue;
      const col=symmetric?Math.min(c,size-1-c):c,old=moves.get(col);
      if(!old||old.score===null&&move.score!==null||Number(!!move.proven)>Number(!!old.proven)||!!move.proven===!!old.proven&&
        (move.depth>old.depth||move.depth===old.depth&&c===col))
        moves.set(col,{...move,column:col,...(symmetric&&c!==col&&Number.isInteger(move.reply)?{reply:size-1-move.reply}:{})});
    }
    return Array.from({length:size},(_,c)=>{const move=moves.get(symmetric?Math.min(c,size-1-c):c);
      return move&&{...move,column:c,...(symmetric&&c>Math.floor((size-1)/2)&&Number.isInteger(move.reply)?{reply:size-1-move.reply}:{})};}).filter(Boolean);
  }
  function entriesFor(key,size){const reflected=mirrorKey(key);return cache.filter(e=>(e.key===key||e.key===reflected)&&validCachedClaim(e)).map(e=>mirrorEntry(e,key,size));}
  function validCachedClaim(entry){
    const [width,side,packed]=String(entry?.key||'').split(':'),size=Number(width),turn=Number(side);
    if(!GRAVITY_BOARD_SIZES.includes(size)||![1,2].includes(turn)||packed?.length!==gravityCapacity(size))return false;
    const board=Array(100).fill(0);for(let c=0;c<size;c++)for(let r=0;r<gravityHeight(size);r++)board[c*10+r]=Number(packed[c*gravityHeight(size)+r]);
    if(!gravityShortMateClaim(board,turn,size,entry.result.score,entry.result.best))return false;
    if(!entry.result.proven)return Math.abs(entry.result.score)<=99888;
    if(Math.abs(entry.result.score)<=99888)return true;
    const distance=100000-Math.abs(entry.result.score);
    if(distance<=5)return true;
    if(entry.result.reason===7)return Math.abs(entry.result.score)===99889;
    return entry.result.score>0&&entry.result.certificate==='forcing-threat'&&
      gravityForcingClaim(board,turn,size,entry.result.score,entry.result.best);
  }
  function correctStoredDistance(result){
    if(result?.reason===7&&result.proven){result.score=result.score>0?99889:-99889;result.depth=0;}
    return result;
  }
  function validBoard(board,size){return GRAVITY_BOARD_SIZES.includes(size)&&Array.isArray(board)&&board.length===100&&board.every((v,i)=>[0,1,2].includes(v)&&(Math.floor(i/10)<size&&i%10<gravityHeight(size)||v===0));}
  function cleanDraft(saved){
    const size=Number(saved?.size),board=saved?.board;
    if(!validBoard(board,size))return null;
    return {size,board:board.slice(),turn:[1,2].includes(saved.turn)?saved.turn:1,brush:[0,1,2].includes(saved.brush)?saved.brush:1,
      depth:limit(saved.depth||14,1,gravityCapacity(size)),timeLimit:TIME_LIMITS.includes(saved.timeLimit)?saved.timeLimit:30,
      autoPlay:!!saved.autoPlay,result:null,progress:null,running:false,message:''};
  }
  function saveCurrent(){const tab=tabs.find(t=>t.id===currentId);if(tab){tab.draft=state;tab.history=history;tab.redo=redoHistory;}}
  function persist(){
    saveCurrent();
    try{localStorage.setItem(WORKSPACES_KEY,JSON.stringify({currentId,nextId,tabs:tabs.map(t=>({id:t.id,name:t.name,draft:{...t.draft,result:null,progress:null,running:false,message:''},history:t.history.slice(-30),redo:t.redo.slice(-30)}))}));
      localStorage.setItem(CACHE_KEY,JSON.stringify(cache));}catch{/* Private mode or a full storage quota still allows this session to work. */}
  }
  function restoreSaved(){
    try{
      const raw=localStorage.getItem(WORKSPACES_KEY),old=raw?null:localStorage.getItem('gravity-four-analysis-tabs-v1');
      const saved=JSON.parse(raw||old||'null');
      if(old&&Array.isArray(saved?.tabs)){
        const incompatible=[];
        saved.tabs=saved.tabs.map(t=>{
          const width=t.draft?.size,board=t.draft?.board;
          if(width!==7&&width!==10)return t;
          if(!Array.isArray(board)||board.length!==100)return null;
          const target=width===7&&board.every((v,i)=>i%10<6||!v)?7:9;
          if(board.some((v,i)=>v&&(Math.floor(i/10)>=target||i%10>=gravityHeight(target)))){incompatible.push(t);return null;}
          const convert=h=>h&&validBoard(h.board,target)?{...h,size:target}:null;
          return {...t,draft:{...t.draft,size:target,depth:Math.min(t.draft.depth||14,gravityCapacity(target))},
            history:(t.history||[]).map(convert).filter(Boolean),redo:(t.redo||[]).map(convert).filter(Boolean)};
        }).filter(Boolean);
        if(incompatible.length)legacyExport=old;
      }
      if(Array.isArray(saved?.tabs)){
        tabs=saved.tabs.slice(0,MAX_TABS).map(t=>({id:t.id,name:String(t.name||'局面').slice(0,30),draft:cleanDraft(t.draft),
          history:(Array.isArray(t.history)?t.history:[]).filter(h=>validBoard(h.board,h.size)&&[1,2].includes(h.turn)).slice(-30),
          redo:(Array.isArray(t.redo)?t.redo:[]).filter(h=>validBoard(h.board,h.size)&&[1,2].includes(h.turn)).slice(-30)})).filter(t=>Number.isInteger(t.id)&&t.draft);
      }
      const entries=JSON.parse(localStorage.getItem(CACHE_KEY)||'[]');
      if(Array.isArray(entries))cache=entries.filter(e=>typeof e.key==='string'&&e.result&&Number.isInteger(e.result.best)&&Number.isFinite(e.result.score)&&Number.isInteger(e.result.depth)&&e.result.reason!==7&&validCachedClaim(e)).slice(-MAX_CACHE);
      if(tabs.some(t=>t.id===saved?.currentId))currentId=saved.currentId;
      nextId=Math.max(2,...tabs.map(t=>t.id+1));
    }catch{tabs=[];cache=[];}
    if(!tabs.length)tabs=[{id:1,name:'局面 1',draft:state,history:[],redo:[]}];
    if(!tabs.some(t=>t.id===currentId))currentId=tabs[0].id;
    const selected=tabs.find(t=>t.id===currentId);state=selected.draft;history=selected.history;redoHistory=selected.redo;
    $('editor-legacy-export').hidden=!legacyExport;
    initialized=true;recall();
  }
  function childPosition(board,size,turn,column){
    const next=board.slice(),rows=gravityHeight(size);let row=0;
    while(row<rows&&next[column*10+row])row++;
    if(row===rows)return null;
    next[column*10+row]=turn;
    return {board:next,key:positionKey(next,size,3-turn)};
  }
  function refuted(entry,board=state.board,size=state.size,turn=state.turn){
    if(!entry||entry.result.proven&&entry.result.score< -99888)return false;
    return rejectedMoves.has(entry.key+':'+entry.result.best);
  }
  function refutedByProofs(entry,proofs,board,size,turn){
    if(!entry||entry.result.proven&&entry.result.score< -99888)return false;
    const child=childPosition(board,size,turn,entry.result.best);
    return !!child&&proofs.some(p=>p.size===size&&p.turn===3-turn&&p.board===child.key.split(':')[2]&&p.outcome===1);
  }
  function recordRefutations(proofs,board,size,turn){
    const key=positionKey(board,size,turn);
    for(let c=0;c<size;c++){
      const child=childPosition(board,size,turn,c);
      if(child&&proofs.some(p=>p.size===size&&p.turn===3-turn&&p.board===child.key.split(':')[2]&&p.outcome===1))rejectedMoves.add(key+':'+c);
    }
  }
  function cachedEntry(){
    const key=positionKey(),candidates=entriesFor(key,state.size).filter(e=>!refuted(e)&&(state.autoPlay||!e.result.forcedMove));
    const best=candidates.sort((a,b)=>Number(!!b.result.proven||!!b.result.forcedMove)-Number(!!a.result.proven||!!a.result.forcedMove)||b.result.depth-a.result.depth||b.budget-a.budget)[0];
    return best?{...best,result:{...best.result,moveScores:mergeScores(key,state.size,...candidates.map(e=>e.result.moveScores))}}:null;
  }
  function resumableEntry(board=state.board,size=state.size,turn=state.turn,target=inspect().effectiveDepth){
    const key=positionKey(board,size,turn),entries=entriesFor(key,size),best=entries.filter(e=>e.result?.checkpoint?.version===1&&e.result.depth<target&&
      !e.result.proven&&!e.result.forcedMove).sort((a,b)=>b.result.depth-a.result.depth||
        (b.result.checkpoint.work??b.result.nodes??0)-(a.result.checkpoint.work??a.result.nodes??0))[0];
    return best?{...best,result:{...best.result,moveScores:mergeScores(key,size,...entries.map(e=>e.result.moveScores))}}:null;
  }
  function sufficient(entry,depth=inspect().effectiveDepth,budget=state.timeLimit*1000){
    return !!entry&&(!!entry.result.proven||!!entry.result.forcedMove||entry.result.depth>=depth||entry.budget>=budget&&entry.requestedDepth>=depth&&!entry.result.interrupted);
  }
  function recall(){const entry=cachedEntry();state.result=entry?{...clone(entry.result),fromCache:true}:null;
    state.message=entry?'保存済みの探索結果を表示しています。':'ここから探索できます。';}
  function rememberResult(result,board,turn,size,requestedDepth,budget,sync=true){
    if(!Number.isInteger(result?.best)||result.best<0||result.best>=size||!Number.isFinite(result.score)||!Number.isInteger(result.depth))return;
    const {provenPositions,...storedResult}=result;
    const key=positionKey(board,size,turn),previousScores=entriesFor(key,size).map(e=>e.result.moveScores);
    cache=cache.filter(e=>!(e.key===key&&
      !(e.result?.checkpoint&&!result.checkpoint)&&
      (e.requestedDepth===requestedDepth&&e.budget===budget||e.result?.interrupted&&e.result.depth<=result.depth)));
    storedResult.moveScores=mergeScores(key,size,storedResult.moveScores,...previousScores);
    cache.push({key,requestedDepth,budget,result:clone({...storedResult,applied:false,appliedCell:undefined,fromCache:false})});
    if(cache.length>MAX_CACHE)cache.splice(0,cache.length-MAX_CACHE);persist();
    if(sync&&sharedAnalysis())analysisRequest('/api/analysis',{method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({size,turn,board:positionKey(board,size,turn).split(':')[2],requestedDepth,budget,result:storedResult})})
      .then(response=>{if(!response.ok)reportSyncFailure();},reportSyncFailure);
    if(sync&&!result.interrupted&&provenPositions?.length)uploadProofs(provenPositions);
  }
  function uploadProofs(proofs){
    if(!sharedAnalysis())return;
    for(let i=0;i<proofs.length;i+=128)analysisRequest('/api/proofs',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({proofs:proofs.slice(i,i+128)})}).catch(()=>{});
  }
  async function sharedProofs(board,size,turn,depth){
    if(!sharedAnalysis())return [];
    const query=new URLSearchParams({size,turn,board:positionKey(board,size,turn).split(':')[2],maxPly:depth});
    const requests=['/api/proofs?'+query];
    const lists=await Promise.all(requests.map(async url=>{
      try{const response=await analysisRequest(url,{cache:'no-store'});if(!response.ok)return [];
        const data=await response.json();return Array.isArray(data.proofs)?data.proofs:[];
      }catch{return [];}
    }));
    return lists.flat();
  }
  async function sharedLosingMoves(board,size,turn){
    if(!sharedAnalysis())return [];
    try{
      const query=new URLSearchParams({size,turn,board:positionKey(board,size,turn).split(':')[2]});
      const response=await analysisRequest('/api/analysis/children?'+query,{cache:'no-store'});
      if(!response.ok)return [];
      const data=await response.json();return Array.isArray(data.proofs)?data.proofs:[];
    }catch{return [];}
  }
  function combineProofs(...lists){
    const merged=new Map();
    for(const list of lists)for(const proof of list||[])if(proof?.size&&proof.board&&[1,-1].includes(proof.outcome))
      merged.set(proof.size+':'+proof.turn+':'+proof.board,proof);
    return [...merged.values()];
  }
  async function sharedEntry(board=state.board,size=state.size,turn=state.turn){
    if(!sharedAnalysis())return null;
    try {
      const key=positionKey(board,size,turn).split(':')[2];
      const response=await analysisRequest('/api/analysis?'+new URLSearchParams({size,turn,board:key}),{cache:'no-store'});
      if(!response.ok)return null;
      const entry=await response.json();
      if(!entry?.result||!Number.isInteger(entry.result.best))return null;
      if(ignoredSharedKeys.has(positionKey(board,size,turn)))return null;
      correctStoredDistance(entry.result);
      if(entry.resume?.checkpoint&&Number.isInteger(entry.resume.depth)){
        const resumeKey=positionKey(board,size,turn);
        const work=entry.resume.checkpoint.work??entry.resume.nodes??0;
        if(!cache.some(e=>e.key===resumeKey&&e.result?.checkpoint&&
          (e.result.depth>entry.resume.depth||e.result.depth===entry.resume.depth&&(e.result.checkpoint.work??e.result.nodes??0)>=work))){
          cache.push({key:resumeKey,requestedDepth:entry.resume.depth,budget:entry.budget,result:entry.resume});
        }
      }
      const local=cache.filter(e=>e.key===positionKey(board,size,turn)).sort((a,b)=>Number(!!b.result.proven)-Number(!!a.result.proven)||b.result.depth-a.result.depth)[0];
      if(!local||Number(!!entry.result.proven)>Number(!!local.result.proven)||entry.result.depth>local.result.depth||entry.result.moveScores?.length){
        cache.push({key:positionKey(board,size,turn),requestedDepth:entry.requestedDepth,budget:entry.budget,result:entry.result});
        if(cache.length>MAX_CACHE)cache.splice(0,cache.length-MAX_CACHE);persist();
      }
      if(cache.length>MAX_CACHE)cache.splice(0,cache.length-MAX_CACHE);persist();
      return cachedEntry();
    }catch{return null;}
  }
  function recallShared(){
    const token=revision,board=state.board.slice(),size=state.size,turn=state.turn;
    const key=positionKey(board,size,turn);
    recallManual(board,size,turn,token);
    sharedEntry(board,size,turn).then(entry=>{
      if(!active||state.running||token!==revision||!entry)return;
      const proofs=verifiedProofCache.get(key)||[];
      if(refutedByProofs(entry,proofs,board,size,turn))return;
      if(state.result&&!state.result.applied&&
        (Number(!!state.result.proven)>Number(!!entry.result.proven)||
          !!state.result.proven===!!entry.result.proven&&state.result.depth>entry.result.depth))return;
      state.result={...clone(entry.result),fromCache:true};state.message='共有された探索結果を表示しています。';paint();
    });
    Promise.all([sharedLosingMoves(board,size,turn),sharedProofs(board,size,turn,1)]).then(groups=>{
      if(token!==revision)return;
      const proofs=combineProofs(...groups);
      verifiedProofCache.set(key,proofs);
      recordRefutations(proofs,board,size,turn);
      if(!active||state.running)return;
      if(state.result&&refutedByProofs({key,result:state.result},proofs,board,size,turn)){
        state.result=null;state.message='以前の候補が相手の確定勝ちに通じます。再探索してください。';paint();return;
      }
    });
  }
  async function recallManual(board,size,turn,token){
    if(!sharedAnalysis())return;
    try{
      const query=new URLSearchParams({size,turn,board:positionKey(board,size,turn).split(':')[2]});
      const response=await analysisRequest('/api/manual-moves?'+query,{cache:'no-store'});
      if(!response.ok)return;
      const data=await response.json();
      if(token!==revision||positionKey()!==positionKey(board,size,turn)||manualSaving)return;
      manualMarks.set(positionKey(board,size,turn),Object.fromEntries((data.marks||[]).map(m=>[m.column,m.mark])));
      paint();
    }catch{/* Offline: keep the last loaded labels visible. */}
  }
  async function setManualMark(column,mark){
    const check=inspect(),size=state.size,turn=state.turn,board=state.board.slice(),key=positionKey(board,size,turn);
    if(!sharedAnalysis()||manualSaving||state.running||!check.valid||!Number.isInteger(column)||column<0||column>=size||check.heights[column]>=gravityHeight(size)||!['win','loss'].includes(mark))return false;
    const before={...(manualMarks.get(key)||{})},next={...before},value=before[column]===mark?null:mark;
    const symmetric=mirrorKey(key)===key,paired=size-1-column;
    for(const c of symmetric?[column,paired]:[column]){if(value)next[c]=value;else delete next[c];}
    manualMarks.set(key,next);manualSaving=true;manualMessage='保存中…';revision++;paint();
    try{
      const response=await analysisRequest('/api/manual-moves',{method:'PUT',headers:{'content-type':'application/json'},
        body:JSON.stringify({size,turn,board:key.split(':')[2],column,mark:value})});
      if(!response.ok)throw Error('save failed');
      manualMessage='保存しました。';return true;
    }catch{
      manualMarks.set(key,before);manualMessage='保存できませんでした。もう一度お試しください。';return false;
    }finally{manualSaving=false;if(positionKey()===key)paint();}
  }
  function renderTabs(){
    const strip=$('editor-tabs');strip.replaceChildren();
    for(const tab of tabs){
      const item=document.createElement('span');item.className='editor-tab-item'+(tab.id===currentId?' selected':'');
      const button=document.createElement('button');button.type='button';button.role='tab';button.className='editor-tab-button';
      button.id='editor-tab-'+tab.id;button.dataset.editorTab=tab.id;button.textContent=tab.name;button.setAttribute('aria-selected',String(tab.id===currentId));button.setAttribute('aria-controls','editor-view');button.tabIndex=tab.id===currentId?0:-1;
      button.addEventListener('click',()=>switchTab(tab.id));item.append(button);
      if(tabs.length>1){const close=document.createElement('button');close.type='button';close.className='editor-tab-close';close.textContent='×';close.setAttribute('aria-label',tab.name+'を閉じる');close.addEventListener('click',()=>closeTab(tab.id));item.append(close);}
      strip.append(item);
    }
    $('editor-add-tab').disabled=tabs.length>=MAX_TABS;
    $('editor-add-tab').title=tabs.length>=MAX_TABS?'同時に開ける局面は12件までです。':'';
    $('editor-copy-tab').disabled=tabs.length>=MAX_TABS;
    $('editor-tab-name').value=tabs.find(t=>t.id===currentId)?.name||'';
  }
  function switchTab(id){
    if(id===currentId||!tabs.some(t=>t.id===id))return false;
    cancel(true);saveCurrent();currentId=id;const selected=tabs.find(t=>t.id===id);
    state=selected.draft;history=selected.history;redoHistory=selected.redo;revision++;
    recall();if(active){build();paint();recallShared();$('editor-tab-'+id)?.focus();}persist();return true;
  }
  function addTab(copy=false){
    if(tabs.length>=MAX_TABS)return false;
    const draft=copy?cleanDraft(state):{...cleanDraft({...state,board:Array(100).fill(0)}),turn:1};
    const id=nextId++;tabs.push({id,name:'局面 '+id,draft,history:[],redo:[]});persist();switchTab(id);return id;
  }
  function closeTab(id){
    if(tabs.length<=1)return false;
    if(id===currentId){const other=tabs.find(t=>t.id!==id);switchTab(other.id);}
    tabs=tabs.filter(t=>t.id!==id);renderTabs();persist();return true;
  }
  function renameTab(name){const tab=tabs.find(t=>t.id===currentId);if(!tab)return false;
    tab.name=String(name).trim().slice(0,30)||'局面 '+tab.id;renderTabs();persist();return true;}
  function inspect() {
    const heights=Array(state.size).fill(0),floating=[],wins=new Set(),counts=[0,0,0];
    for(let c=0;c<state.size;c++) {
      let gap=false;
      for(let r=0;r<gravityHeight(state.size);r++) {
        const i=c*10+r,value=state.board[i];
        if(value){counts[value]++;if(gap)floating.push(i);else heights[c]++;}
        else gap=true;
      }
    }
    for(const line of gravityGeometry(state.size).windows)if(state.board[line[0]]&&line.every(i=>state.board[i]===state.board[line[0]]))for(const i of line)wins.add(i);
    const pieces=counts[1]+counts[2],remaining=gravityCapacity(state.size)-pieces;
    let error='';
    if(floating.length)error='下に空きマスがある石があります。「下に詰める」で重力に合う盤面へ直せます。';
    else if(wins.size)error='すでに4つ以上つながっています。終局した盤面なので、次の1手は探索しません。';
    else if(!remaining)error='盤面が満杯です。次に置けるマスがありません。';
    return {heights,floating,winCells:[...wins],counts,pieces,remaining,error,valid:!error,effectiveDepth:Math.min(state.depth,remaining)};
  }
  function snapshot(){return {size:state.size,board:state.board.slice(),turn:state.turn,
    result:state.result&&!state.result.applied?clone(state.result):null,
    manualMarks:{...(manualMarks.get(positionKey())||{})}};}
  function remember(){history.push(snapshot());if(history.length>100)history.shift();redoHistory=[];}
  function cancel(keepPartial=false) {
    if(!state.running)return;
    const wasPreparing=preparing;revision++;state.running=false;preparing=false;clearInterval(clockTimer);clockTimer=null;
    if(!wasPreparing)config.stop();
    if(keepPartial&&state.progress?.moveScores?.length&&Number.isInteger(state.progress.best)&&state.progress.best>=0){
      state.result={...state.progress,interrupted:true,requestedDepth:state.depth,effectiveDepth:inspect().effectiveDepth};
      if(lastCheckpoint){
        if(lastCheckpoint.depth===state.result.depth&&!state.result.proven&&!state.result.forcedMove)
          state.result.checkpoint=lastCheckpoint.checkpoint;
        else if(!state.result.checkpoint)
          rememberResult(lastCheckpoint,state.board,state.turn,state.size,state.depth,Math.round(lastCheckpoint.elapsed));
      }
      rememberResult(state.result,state.board,state.turn,state.size,state.depth,0);
    }
    state.progress=null;lastCheckpoint=null;state.message='探索を停止しました。盤面は変更していません。';
    persist();
  }
  function changed(message='') {
    cancel();revision++;state.result=null;state.progress=null;recall();if(message)state.message=message;paint();persist();recallShared();
  }
  function build() {
    cells=Array(100).fill(null);$('editor-matrix').replaceChildren();
    $('editor-play-columns').replaceChildren();
    $('editor-board-area').style.setProperty('--board-size',state.size);
    $('editor-board-area').setAttribute('aria-label',state.size+'列'+gravityHeight(state.size)+'行の編集盤。マスを押して石を配置・削除できます。');
    for(let r=gravityHeight(state.size)-1;r>=0;r--)for(let c=0;c<state.size;c++) {
      const i=c*10+r,button=document.createElement('button');button.type='button';button.className='hole editor-cell';button.dataset.editorCell=i;button.dataset.editorCol=c;button.dataset.editorRow=r;
      const disc=document.createElement('span');disc.className='disc';button.append(disc);
      button.addEventListener('click',event=>setCell(c,r,event.shiftKey?0:state.brush,true));
      button.addEventListener('contextmenu',event=>{event.preventDefault();setCell(c,r,0);});
      $('editor-matrix').append(button);cells[i]=button;
    }
    $('editor-column-labels').replaceChildren();
    for(let c=0;c<state.size;c++){
      const label=document.createElement('span');label.textContent=String(c+1).padStart(2,'0');$('editor-column-labels').append(label);
      const drop=document.createElement('button');drop.type='button';drop.dataset.playColumn=c;drop.textContent=String(c+1);drop.setAttribute('aria-label','第'+(c+1)+'列に手番のコマを落とす');
      drop.addEventListener('click',()=>playColumn(c));$('editor-play-columns').append(drop);
    }
  }
  function updateNumbers() {
    $('editor-depth-range').max=gravityCapacity(state.size);$('editor-depth-number').max=gravityCapacity(state.size);
    $('editor-depth-range').value=state.depth;$('editor-depth-number').value=state.depth;$('editor-depth-label').textContent=state.depth;
    $('editor-time-limit').value=state.timeLimit;
  }
  function paintSearchCounters(stats){
    $('editor-nodes').textContent=stats.nodes!=null?Number(stats.nodes).toLocaleString('ja-JP'):'—';
    $('editor-elapsed').textContent=stats.elapsed!=null?(stats.elapsed/1000).toFixed(2)+'秒':'—';
  }
  function progressStatus(stats){
    return stats.note||(stats.searchingDepth?stats.searchingDepth+'手目を探索中':'反復深化で探索中');
  }
  function paint(fast=false) {
    if(!active)return;
    const check=inspect(),stats=state.running&&state.progress?state.progress:state.result,color=COLORS[state.turn];
    const target=state.result&&!state.result.applied&&state.result.best>=0&&check.heights[state.result.best]<gravityHeight(state.size)?state.result.best*10+check.heights[state.result.best]:-1;
    if(!fast) {
    $('editor-board-area').style.setProperty('--preview',color.hex);$('editor-board-area').style.setProperty('--preview-rgb',color.rgb);
    $('editor-board-area').style.setProperty('--brush-color',COLORS[state.brush]?.hex||'#abbacb');
    for(let i=0;i<100;i++)if(cells[i]) {
      const piece=state.board[i],c=Math.floor(i/10),r=i%10;
      cells[i].className='hole editor-cell'+(piece?' p'+piece:'')+(check.floating.includes(i)?' editor-floating':'')+(check.winCells.includes(i)?' winning':'')+(i===target?' hint':'')+(state.result?.appliedCell===i?' last':'');
      cells[i].disabled=state.running;
      const label='第'+(c+1)+'列、下から'+(r+1)+'段。'+(piece?COLORS[piece].name:'空きマス')+'。';
      cells[i].setAttribute('aria-label',label+(state.brush?'選択色を置く。':'削除する。'));cells[i].title=label;
    }
    $('editor-size-label').textContent=gravityHeight(state.size)+' × '+state.size;$('editor-piece-count').textContent=String(check.pieces).padStart(2,'0');$('editor-capacity').textContent='/ '+gravityCapacity(state.size);
    $('editor-count-orange').textContent=check.counts[1];$('editor-count-cyan').textContent=check.counts[2];
    $('editor-turn-title').textContent=preparing?'保存済みの結果を照合中':state.running?'指定した局面を探索中':state.result?.applied?'確定手を1つ置きました':state.result?'候補手を確認してください':'マスを押して、局面を作成';
    $('editor-turn-detail').textContent=preparing?'候補を確認しています。時間がかかる場合は停止できます。':state.running?'通常探索の目標 '+Math.min(state.depth,check.remaining)+' 手先 · 上限 '+durationLabel(state.timeLimit):state.brush?COLORS[state.brush].name+'を配置。もう一度押すと削除。':'消したいマスを押してください。';
    $('editor-effective-depth').textContent=check.remaining?'実際の目標 '+check.effectiveDepth+' 手 / 残り '+check.remaining+' マス':'残り0マス';
    $('editor-prompt').textContent='次の手番：'+color.name+' · 石の個数・手番は自由に指定';
    $('editor-validation').textContent=(state.result?.applied?state.message+(check.error?' '+check.error:''):check.error||state.message)||'重力に合う盤面です。次の1手を探索できます。';
    $('editor-validation').classList.toggle('invalid',!!check.error);
    for(const button of document.querySelectorAll('[data-editor-brush]')){const on=Number(button.dataset.editorBrush)===state.brush;button.classList.toggle('selected',on);button.setAttribute('aria-pressed',String(on));button.disabled=state.running;}
    for(const button of document.querySelectorAll('[data-editor-size]')){const on=Number(button.dataset.editorSize)===state.size;button.classList.toggle('selected',on);button.setAttribute('aria-pressed',String(on));button.disabled=state.running;}
    for(const button of document.querySelectorAll('[data-editor-turn]')){const on=Number(button.dataset.editorTurn)===state.turn;button.classList.toggle('selected',on);button.setAttribute('aria-pressed',String(on));button.disabled=state.running;}
    $('editor-undo').disabled=state.running||!history.length;$('editor-redo').disabled=state.running||!redoHistory.length;
    for(const id of ['editor-clear','editor-compact','editor-copy-match','editor-depth-number','editor-depth-range','editor-time-limit'])$(id).disabled=state.running;
    $('editor-auto-play').checked=state.autoPlay;$('editor-auto-play').disabled=state.running;
    $('editor-search').disabled=state.running;$('editor-stop').hidden=!state.running;
    $('editor-play-columns').style.setProperty('--board-size',state.size);
    for(const button of $('editor-play-columns').children)button.disabled=state.running||!check.valid||check.heights[Number(button.dataset.playColumn)]>=gravityHeight(state.size);
    const entry=cachedEntry(),reusable=sufficient(entry);
    $('editor-search').textContent=preparing?'結果を照合中…':state.running?'探索しています…':!check.valid?'盤面を確認':reusable?'保存済みの結果を表示':'次の1手を探索';
    $('editor-deepen').hidden=state.running||!check.valid||!entry;
    $('editor-deepen').disabled=state.running;
    $('editor-deepen').textContent=resumableEntry()?'続きから深く探索':'もう一度探索する';
    $('editor-fresh').hidden=state.running||!check.valid||!entry;
    $('editor-cache-note').textContent=check.error|| (entry
      ?'この局面の記録：'+entry.result.depth+'手先 · '+(state.result?.proofHits?'確定局面 '+state.result.proofHits+' 件再利用 · ':'')+(resumableEntry()?'続きから探索できます':reusable?'再利用できます':'設定に合わせて探索できます')
      :'この局面の探索記録はまだありません');
    $('editor-cache-note').classList.toggle('invalid',!!check.error);
    $('editor-thinking-progress').hidden=!state.running;
    }
    $('editor-result').hidden=!stats;
    if(!fast){
      const labels=manualMarks.get(positionKey())||{},list=$('editor-manual-list');list.replaceChildren();
      $('editor-manual-panel').hidden=!sharedAnalysis()||!check.valid;
      if(sharedAnalysis()&&check.valid)for(let column=0;column<state.size;column++){
        if(check.heights[column]>=gravityHeight(state.size))continue;
        const row=document.createElement('div');row.className='editor-manual-row';
        const title=document.createElement('strong');title.textContent='第'+(column+1)+'列';row.append(title);
        for(const [mark,label] of [['win','勝ち確'],['loss','負け確']]){
          const button=document.createElement('button');button.type='button';button.dataset.mark=mark;
          button.textContent=label;button.classList.toggle('selected',labels[column]===mark);
          button.setAttribute('aria-pressed',String(labels[column]===mark));
          button.setAttribute('aria-label','第'+(column+1)+'列を'+label+'として手動記録'+(labels[column]===mark?'解除':''));
          button.disabled=state.running||manualSaving;
          button.addEventListener('click',()=>setManualMark(column,mark));row.append(button);
        }
        list.append(row);
      }
      $('editor-manual-note').textContent=manualMessage||'手動記録は全ブラウザで共有。探索の証明には使いません。';
    }
    if(stats) {
      $('editor-best-col').textContent=Number.isInteger(stats.best)&&stats.best>=0?'第'+String(stats.best+1).padStart(2,'0')+'列':'—';
      const depth=stats.depth||0;
      $('editor-reached-depth').textContent=stats.reason===7?'不明':depth+'手';$('editor-reached-label').textContent=stats.reason===7?'確定までの手数':stats.forcedMove?'即決判定':stats.certificate?'検証した手順長':'完了深度';
      paintSearchCounters(stats);
      $('editor-score').textContent=stats.forcedMove?'未評価（唯一の手）':stats.reason===7||Math.abs(stats.score)===99889?(stats.score>0?'勝利確定':'敗北確定')+'（手数不明）':stats.score!=null?(stats.score>0?'+':'')+stats.score:'—';
      $('editor-result-color').textContent=COLORS[stats.turn||state.turn].name+(stats.applied?'の配置前の候補':'の次の候補');
      $('editor-result-status').textContent=state.running?progressStatus(stats):stats.applied?'配置前の結果 · 1手配置済み':stats.fromCache?'保存済みの結果':stats.forcedMove?'唯一の手を即決':stats.interrupted?'停止時点の候補':stats.proven?'勝敗を探索内で確認':depth>=(stats.effectiveDepth||check.effectiveDepth)?'目標深度まで完了':'時間上限で終了 · 到達深度を表示';
      const line=$('editor-pv');line.replaceChildren();
      (stats.pv||[]).slice(0,12).forEach((c,i)=>{if(i){const arrow=document.createElement('span');arrow.className='pv-arrow';arrow.textContent='→';line.append(arrow);}const chip=document.createElement('span');chip.className='pv-chip p'+(i%2?3-(stats.turn||state.turn):(stats.turn||state.turn));chip.textContent=c+1;line.append(chip);});
      const labels=manualMarks.get(positionKey())||{};
      const moves=Array.isArray(stats.moveScores)?stats.moveScores.filter(m=>Number.isInteger(m.column)&&m.column>=0&&m.column<state.size):[];
      for(const [column,mark] of Object.entries(labels))if(['win','loss'].includes(mark)&&!moves.some(m=>m.column===Number(column))&&check.heights[column]<gravityHeight(state.size))
        moves.push({column:Number(column),score:null,depth:0,proven:false});
      const losses=moves.filter(m=>m.proven&&m.score<-99888||labels[m.column]==='loss').sort((a,b)=>a.column-b.column);
      const candidates=moves.filter(m=>!losses.includes(m)).sort((a,b)=>Number(b.column===stats.best)-Number(a.column===stats.best)||(b.score??-Infinity)-(a.score??-Infinity));
      const formatScore=m=>m.score==null?'未評価':m.proven&&Math.abs(m.score)>99888?(m.score>0?'勝ち確':'負け確')+(Math.abs(m.score)===99889?' · 手数不明':''):((m.score>0?'+':'')+m.score);
      for(const [id,list] of [['editor-candidates',candidates],['editor-losing-moves',losses]]){
        const container=$(id);container.replaceChildren();
        for(const move of list){const item=document.createElement('div');item.className='editor-move-item'+(move.column===stats.best?' selected':'');
          const label=document.createElement('b');label.textContent='第'+(move.column+1)+'列';
          const value=document.createElement('span');value.textContent=formatScore(move)+(!move.proven?' · '+(move.depth?move.depth+'手先':'初期評価'):'')+(labels[move.column]?' · 手動'+(labels[move.column]==='win'?'勝ち確':'負け確'):'');
          item.append(label,value);container.append(item);}
      }
      $('editor-candidates-section').hidden=!candidates.length;
      $('editor-losing-section').hidden=!losses.length;
    }
    $('editor-apply-best').disabled=state.running||!state.result||state.result.applied||!check.valid||target<0||(manualMarks.get(positionKey())||{})[state.result.best]==='loss';
    if(!fast){updateNumbers();renderTabs();config.onPaint?.({size:state.size});}
  }
  function activate() {
    active=true;
    if(!initialized){state.size=config.getMatch().size;state.depth=Math.min(14,gravityCapacity(state.size));initialized=true;}
    $('editor-workspaces').hidden=false;build();paint();recallShared();
  }
  function deactivate(){cancel(true);active=false;$('editor-workspaces').hidden=true;$('editor-matrix').replaceChildren();cells=[];persist();}
  function setCell(c,r,value,toggle=false) {
    if(!active||state.running||!Number.isInteger(c)||!Number.isInteger(r)||c<0||c>=state.size||r<0||r>=gravityHeight(state.size)||![0,1,2].includes(value))return false;
    const i=c*10+r,next=toggle&&state.board[i]===value?0:value;if(state.board[i]===next)return true;
    remember();state.board[i]=next;changed();return true;
  }
  function setBrush(value){if([0,1,2].includes(Number(value))&&!state.running){state.brush=Number(value);paint();persist();}}
  function setSize(size) {
    size=Number(size);if(!GRAVITY_BOARD_SIZES.includes(size)||size===state.size||state.running)return false;
    remember();initialized=true;state.size=size;state.board=Array(100).fill(0);state.depth=Math.min(state.depth,gravityCapacity(size));changed('盤面サイズを変更し、編集盤を空にしました。');if(active){build();paint();}return true;
  }
  function setTurn(turn){if([1,2].includes(Number(turn))&&!state.running){state.turn=Number(turn);changed();}}
  function setDepth(depth){if(!state.running){state.depth=limit(depth,1,gravityCapacity(state.size));changed();}}
  function setAutoPlay(value){if(!state.running){state.autoPlay=!!value;paint();persist();}}
  function setTimeLimit(seconds){if(!state.running&&TIME_LIMITS.includes(Number(seconds))){state.timeLimit=Number(seconds);changed();}}
  function clear(){if(!state.running){remember();state.board.fill(0);changed('編集盤を空にしました。');}}
  function compact(){if(state.running)return;remember();for(let c=0;c<state.size;c++){const pieces=[];for(let r=0;r<gravityHeight(state.size);r++)if(state.board[c*10+r])pieces.push(state.board[c*10+r]);for(let r=0;r<gravityHeight(state.size);r++)state.board[c*10+r]=pieces[r]||0;}changed('石を下に詰めました。色の並び順はそのままです。');}
  function restore(saved){
    state.size=saved.size;state.board=saved.board.slice();state.turn=saved.turn;
    state.depth=Math.min(state.depth,gravityCapacity(state.size));changed();
    const key=positionKey();
    if(!manualMarks.has(key)&&saved.manualMarks&&typeof saved.manualMarks==='object')manualMarks.set(key,{...saved.manualMarks});
    if(!state.result&&saved.result&&!saved.result.applied&&Number.isInteger(saved.result.best)&&
      Number.isFinite(saved.result.score)&&Number.isInteger(saved.result.depth)){
      state.result={...clone(saved.result),fromCache:true};state.message='戻した局面の探索結果を表示しています。';
    }
    build();paint();
  }
  function undo(){if(state.running||!history.length)return;redoHistory.push(snapshot());restore(history.pop());}
  function redo(){if(state.running||!redoHistory.length)return;history.push(snapshot());restore(redoHistory.pop());}
  function loadPosition(board,size=state.size,turn=state.turn) {
    size=Number(size);turn=Number(turn);
    if(!GRAVITY_BOARD_SIZES.includes(size)||![1,2].includes(turn)||!board||board.length!==100)return false;
    const copy=Array.from(board);
    for(let c=0;c<10;c++)for(let r=0;r<10;r++)if(![0,1,2].includes(copy[c*10+r])||((c>=size||r>=gravityHeight(size))&&copy[c*10+r]))return false;
    if(state.running)cancel();remember();initialized=true;state.board=copy;state.size=size;state.turn=turn;state.depth=Math.min(state.depth,gravityCapacity(size));changed();if(active){build();paint();}return true;
  }
  function copyMatch(){const match=config.getMatch();loadPosition(match.board,match.size,match.turn);state.message='対局の局面をコピーしました。元の対局は変更していません。';paint();}
  async function searchNext(force=false,clean=false) {
    if(!active||state.running)return null;const check=inspect();if(!check.valid){state.message=check.error;paint();return null;}
    const token=++revision,board=state.board.slice(),turn=state.turn,size=state.size,depth=check.effectiveDepth,budget=state.timeLimit*1000;
    const key=positionKey(board,size,turn);
    if(clean){cache=cache.filter(entry=>entry.key!==key);ignoredSharedKeys.add(key);verifiedProofCache.delete(key);persist();}
    state.result=null;state.progress=null;state.running=true;preparing=false;state.message='';searchStarted=performance.now();
    lastCheckpoint=null;nextSyncAt=searchStarted+30000;progressDetails='';paint();
    clearInterval(clockTimer);clockTimer=setInterval(()=>{
      if(!state.running||preparing)return;
      const elapsed=performance.now()-searchStarted;
      $('editor-progress-fill').style.width=Math.min(100,elapsed/budget*100)+'%';
      $('editor-turn-detail').textContent='目標 '+depth+' 手先 · '+(elapsed/1000).toFixed(1)+' 秒経過 / 上限 '+durationLabel(state.timeLimit);
    },100);
    try {
      let proofs=clean?[]:verifiedProofCache.get(key)||[];
      if(!clean&&typeof fetch==='function'){
        const arrived=[[],[]];
        const requests=[sharedLosingMoves(board,size,turn),sharedProofs(board,size,turn,depth)]
          .map((request,index)=>request.then(fresh=>{
            if(token!==revision)return;
            arrived[index]=fresh;
            const all=combineProofs(arrived[0],proofs,arrived[1]);
            verifiedProofCache.set(key,all);recordRefutations(all,board,size,turn);
          }));
        // Keep lookup bounded. Proofs that arrive later are retained for the
        // next search without holding the search button on a slow DB query.
        await Promise.race([Promise.all(requests),new Promise(resolve=>setTimeout(resolve,180))]);
        proofs=combineProofs(arrived[0],proofs,arrived[1]);
      }
      if(token!==revision||!active)return null;
      recordRefutations(proofs,board,size,turn);
      const previous=cachedEntry();
      if(!force&&sufficient(previous,depth,budget)&&!refutedByProofs(previous,proofs,board,size,turn)){
        state.running=false;preparing=false;clearInterval(clockTimer);clockTimer=null;
        state.result={...clone(previous.result),fromCache:true};state.message='保存済みの探索結果を表示しています。';paint();persist();return clone(state.result);
      }
      const checkpointEntry=clean?null:resumableEntry(board,size,turn,depth);
      const resume=checkpointEntry?.result||(!clean?previous?.result:null);
      state.message=checkpointEntry?'保存済みの'+resume.depth+'手先から深掘りしています。':resume?.moveScores?.length?'候補ごとの評価を引き継いで探索しています。':'';paint();
      const result=await config.search(board,turn,budget,depth,size,resume,proofs,{fresh:clean,deep:!state.autoPlay||force});
      if(token!==revision||!active)return null;
      if(refutedByProofs({key:positionKey(board,size,turn),result},verifiedProofCache.get(positionKey(board,size,turn))||[],board,size,turn)){
        state.running=false;clearInterval(clockTimer);clockTimer=null;state.progress=null;
        state.message='候補が相手の検証済みの勝ちに通じます。もう一度探索してください。';paint();return null;
      }
      state.result={...result,requestedDepth:state.depth,effectiveDepth:depth};state.progress=null;state.running=false;clearInterval(clockTimer);clockTimer=null;
      rememberResult(state.result,board,turn,size,state.depth,budget);
      if(state.autoPlay&&(result.forcedMove||(result.proven&&result.score>99888))) {
        remember();const col=result.best,row=check.heights[col],i=col*10+row;
        state.board[i]=turn;state.turn=3-turn;
        state.result={...state.result,applied:true,appliedCell:i,placedColor:turn};
        state.message=(result.forcedMove?(result.reason===2?'唯一の受けを即決':'残る唯一の候補を即決'):'証明できた勝ち手を即決')+'し、第'+(col+1)+'列に1手だけ置きました。';
      } else state.message=result.forcedMove?'唯一の手が確定しました。勝利全体を保証する評価ではありません。':result.proofHits?'確定局面を'+result.proofHits+'回再利用しました。':result.resumedFrom?'保存した'+result.resumedFrom+'手先から探索を続けました。':'候補を表示しました。盤面にはまだ置いていません。';
      paint();persist();return clone(state.result);
    } catch(error) {
      if(token!==revision||!active)return null;state.running=false;preparing=false;state.progress=null;clearInterval(clockTimer);clockTimer=null;
      state.message=error.name==='AbortError'||error.constructor?.name==='Cancelled'?'探索を停止しました。':'探索に失敗しました。盤面を保持したまま再試行できます。';paint();persist();return null;
    }
  }
  function progress(data) {
    if(!active||!state.running)return;state.progress={...data,turn:state.turn};
    if(data.checkpoint?.depth>0){
      const now=performance.now(),sync=now>=nextSyncAt;
      if(sync)nextSyncAt=now+30000;
      lastCheckpoint={...state.progress,interrupted:true};
      rememberResult(lastCheckpoint,state.board,state.turn,state.size,state.depth,Math.max(20,Math.round(data.elapsed||0)),sync);
    }
    $('editor-progress-fill').style.width=Math.min(100,(data.elapsed||0)/(state.timeLimit*1000)*100)+'%';
    const details=JSON.stringify([data.depth,data.best,data.score,data.reason,data.proven,data.forcedMove,data.certificate,data.pv,data.moveScores]);
    if(details!==progressDetails){
      progressDetails=details;paint(true);
    }else{
      paintSearchCounters(data);
      $('editor-result-status').textContent=progressStatus(data);
    }
  }
  function stop(){cancel(true);paint();}
  function applyBest() {
    const check=inspect(),best=state.result?.best;if(state.running||state.result?.applied||!check.valid||!Number.isInteger(best)||best<0||best>=state.size||check.heights[best]>=gravityHeight(state.size))return false;
    remember();state.board[best*10+check.heights[best]]=state.turn;state.turn=3-state.turn;changed('候補手を1つ置き、次の色へ手番を切り替えました。');return true;
  }
  function playColumn(col){
    const check=inspect();if(!active||state.running||!check.valid||!Number.isInteger(col)||col<0||col>=state.size||check.heights[col]>=gravityHeight(state.size))return false;
    remember();state.board[col*10+check.heights[col]]=state.turn;state.turn=3-state.turn;
    changed('第'+(col+1)+'列に置き、手番を交代しました。');return true;
  }
  for(const b of document.querySelectorAll('[data-editor-brush]'))b.addEventListener('click',()=>setBrush(b.dataset.editorBrush));
  for(const b of document.querySelectorAll('[data-editor-size]'))b.addEventListener('click',()=>setSize(b.dataset.editorSize));
  for(const b of document.querySelectorAll('[data-editor-turn]'))b.addEventListener('click',()=>setTurn(b.dataset.editorTurn));
  $('editor-depth-range').addEventListener('input',e=>setDepth(e.target.value));
  $('editor-depth-number').addEventListener('change',e=>setDepth(e.target.value));
  $('editor-time-limit').addEventListener('change',e=>setTimeLimit(e.target.value));
  $('editor-auto-play').addEventListener('change',e=>setAutoPlay(e.target.checked));
  $('editor-clear').addEventListener('click',clear);$('editor-compact').addEventListener('click',compact);$('editor-copy-match').addEventListener('click',copyMatch);
  $('editor-undo').addEventListener('click',undo);$('editor-redo').addEventListener('click',redo);
  $('editor-search').addEventListener('click',()=>searchNext());$('editor-stop').addEventListener('click',stop);$('editor-apply-best').addEventListener('click',applyBest);
  $('editor-deepen').addEventListener('click',()=>searchNext(true));
  $('editor-fresh').addEventListener('click',()=>searchNext(true,true));
  $('editor-add-tab').addEventListener('click',()=>addTab());
  $('editor-copy-tab').addEventListener('click',()=>addTab(true));
  if(syncOrigin){
    $('editor-sync').hidden=false;
    $('editor-sync-forget').hidden=!syncKey;
    if(syncKey)syncStatus('同期キーをこのブラウザに保存済みです。');
    $('editor-sync-form').addEventListener('submit',async event=>{
      event.preventDefault();
      const input=$('editor-sync-key'),key=input.value.trim();
      if(!key||state.running)return;
      const submit=event.submitter;
      if(submit)submit.disabled=true;
      syncStatus('接続を確認しています…');
      try{
        const response=await analysisRequest('/api/sync',{},key);
        if(!response.ok){
          syncStatus(response.status===401?'同期キーが一致しません。':'同期サービスに接続できませんでした。');
          return;
        }
        syncKey=key;input.value='';
        let saved=true;
        try{localStorage.setItem(SYNC_KEY,key);}catch{saved=false;}
        syncStatus(saved?'接続しました。':'このセッションで接続しました。');
        $('editor-sync-forget').hidden=false;paint();recallShared();
      }catch{syncStatus('同期サービスに接続できませんでした。');}
      finally{if(submit)submit.disabled=false;}
    });
    $('editor-sync-forget').addEventListener('click',()=>{
      if(state.running||manualSaving)return;
      syncKey='';revision++;manualMarks.clear();verifiedProofCache.clear();rejectedMoves.clear();
      try{localStorage.removeItem(SYNC_KEY);}catch{/* Private storage may be unavailable. */}
      $('editor-sync-forget').hidden=true;
      syncStatus('接続を解除しました。');paint();
    });
  }
  $('editor-legacy-export').addEventListener('click',()=>{
    if(!legacyExport)return;
    const url=URL.createObjectURL(new Blob([legacyExport],{type:'application/json'})),link=document.createElement('a');
    link.href=url;link.download='gravity-four-old-boards.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  });
  $('editor-tab-name').addEventListener('change',e=>renameTab(e.target.value));
  $('editor-tabs').addEventListener('keydown',e=>{
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)||e.target.getAttribute('role')!=='tab')return;
    e.preventDefault();const index=tabs.findIndex(t=>t.id===currentId);
    const next=e.key==='Home'?0:e.key==='End'?tabs.length-1:(index+(e.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;
    switchTab(tabs[next].id);
  });
  restoreSaved();
  return Object.freeze({activate,deactivate,progress,getState:()=>clone({...state,active,validation:inspect(),historyLength:history.length,redoLength:redoHistory.length}),
    getTabs:()=>tabs.map(t=>({id:t.id,name:t.name,active:t.id===currentId,size:t.draft.size,pieces:t.draft.board.filter(Boolean).length})),
    addTab,switchTab,closeTab,renameTab,playColumn,setCell,setBrush,setSize,setTurn,setDepth,setTimeLimit,setAutoPlay,clear,compact,undo,redo,loadPosition,copyMatch,search:searchNext,research:()=>searchNext(true),fresh:()=>searchNext(true,true),stop,applyBest,markMove:setManualMark});
}
