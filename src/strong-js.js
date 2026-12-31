/* Strong, CSP-safe JavaScript engine. No eval, Worker or WASM required.
 * Incremental four-window counts and winning-square references; 64-bit
 * incremental symmetric Zobrist keys; persistent typed-array TT; PVS;
 * sound forced-threat certificates. Search runs in short synchronous slices,
 * NOT one Promise per node, and yields to the UI between slices.
 */
function createStrongJavaScriptEngine() {
  'use strict';
  const MATE=100000,INF=200000,MAXPLY=112,SLOTS=1<<18,MASK=SLOTS-1,PSLOTS=1<<16,PMASK=PSLOTS-1;
  const keyLo=new Uint32Array(SLOTS),keyHi=new Uint32Array(SLOTS),values=new Int32Array(SLOTS),depths=new Int16Array(SLOTS),bests=new Int8Array(SLOTS),flags=new Uint8Array(SLOTS),ages=new Uint16Array(SLOTS);
  const pLo=new Uint32Array(PSLOTS),pHi=new Uint32Array(PSLOTS),pDepth=new Uint8Array(PSLOTS),pDistance=new Uint8Array(PSLOTS),pBest=new Int8Array(PSLOTS);
  const zLo=new Uint32Array(200),zHi=new Uint32Array(200),tLo=new Uint32Array(2),tHi=new Uint32Array(2),sLo=new Uint32Array(11),sHi=new Uint32Array(11);
  let seed=0x51f6e31a,generation=0,totalSearches=0;
  function random(){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return seed>>>0;}
  for(let i=0;i<200;i++){zLo[i]=random();zHi[i]=random();}
  for(let i=0;i<2;i++){tLo[i]=random();tHi[i]=random();}
  for(let i=0;i<11;i++){sLo[i]=random();sHi[i]=random();}
  const geometries=new Map(),weights=[0,2,15,64,12000],support=[220,112,66,42,28,20,14,10,7,5];
  const knownProofs=new Map();
  function geometry(size) {
    if(geometries.has(size))return geometries.get(size);
    const base=gravityGeometry(size),count=base.windows.length,links=new Int16Array(1600),linkCount=new Uint8Array(100),xor=new Uint8Array(count),center=new Int16Array(size);
    for(let id=0;id<count;id++)for(const i of base.windows[id]){links[i*16+linkCount[i]++]=id;xor[id]^=i;}
    const curve=[11,8,5,3,2];for(let c=0;c<size;c++)center[c]=curve[Math.floor(Math.abs(2*c-(size-1))/2)];
    const g={...base,count,links,linkCount,xor,center};geometries.set(size,g);return g;
  }
  function position(input,size) {
    const g=geometry(size),b=Uint8Array.from(input),h=new Uint8Array(size),a=new Uint8Array(g.count),d=new Uint8Array(g.count),empty=g.xor.slice(),wa=new Uint8Array(100),wd=new Uint8Array(100);
    const p={g,b,h,openCols:size,a,d,empty,wa,wd,threatCols:0,threatRows:new Uint16Array(size),hashLo:0,hashHi:0,mirrorLo:0,mirrorHi:0,score:0,pieces:0,counts:[0,0]};
    // Build from an empty board using the same reversible updates as search.
    b.fill(0);for(let c=0;c<size;c++)for(let r=0;r<g.rows&&input[c*10+r];r++)make(p,c,input[c*10+r]-1);
    return p;
  }
  function line(a,b){return a&&!b?weights[a]:b&&!a?-weights[b]:0;}
  function changeThreat(p,refs,i,delta){
    refs[i]+=delta;
    const column=Math.floor(i/10),bit=1<<(i%10);
    if(p.wa[i]||p.wd[i]){p.threatRows[column]|=bit;p.threatCols|=1<<column;}
    else if(!(p.threatRows[column]&=~bit))p.threatCols&=~(1<<column);
  }
  function change(p,c,s,undo) {
    const r=undo?--p.h[c]:p.h[c]++,i=c*10+r,code=i*2+s,mirror=((p.g.size-1-c)*10+r)*2+s;
    const delta=undo?-1:1;
    if(r===p.g.rows-1)p.openCols-=delta;
    p.hashLo^=zLo[code];p.hashHi^=zHi[code];p.mirrorLo^=zLo[mirror];p.mirrorHi^=zHi[mirror];
    p.score+=delta*(s?-p.g.center[c]:p.g.center[c]);
    for(let k=0;k<p.g.linkCount[i];k++) {
      const id=p.g.links[i*16+k],oldA=p.a[id],oldB=p.d[id];
      if(oldA===3&&!oldB)changeThreat(p,p.wa,p.empty[id],-1);
      if(oldB===3&&!oldA)changeThreat(p,p.wd,p.empty[id],-1);
      p.score-=line(oldA,oldB);p.empty[id]^=i;
      if(s)p.d[id]+=delta;else p.a[id]+=delta;
      const na=p.a[id],nb=p.d[id];p.score+=line(na,nb);
      if(na===3&&!nb)changeThreat(p,p.wa,p.empty[id],1);
      if(nb===3&&!na)changeThreat(p,p.wd,p.empty[id],1);
    }
    p.b[i]=undo?0:s+1;p.pieces+=delta;p.counts[s]+=delta;
  }
  function make(p,c,s){change(p,c,s,false);}function unmake(p,c,s){change(p,c,s,true);}
  function won(p,s){const count=s?p.d:p.a;for(let i=0;i<count.length;i++)if(count[i]===4)return true;return false;}
  function threats(p,s,out) {
    const refs=s?p.wd:p.wa;let n=0;
    for(const c of p.g.order)if(p.h[c]<p.g.rows&&refs[c*10+p.h[c]])out[n++]=c;
    return n;
  }
  function evaluation(p,s) {
    let score=s?-p.score:p.score;
    for(let cols=p.threatCols;cols;cols&=cols-1){
      const c=31-Math.clz32(cols&-cols);
      let rows=p.threatRows[c]&(-1<<p.h[c]);
      while(rows){
        const bit=rows&-rows,r=31-Math.clz32(bit);
        const i=c*10+r,gap=r-p.h[c],a=p.wa[i]?1:0,b=p.wd[i]?1:0;
        let av=a?support[gap]:0,bv=b?support[gap]:0;
        if(!(p.g.rows&1)){if(a&&!(r&1))av+=9;if(b&&(r&1))bv+=9;}
        if(r<p.g.rows-1){if(a&&p.wa[i+1])av+=65;if(b&&p.wd[i+1])bv+=65;}
        score+=s?bv-av:av-bv;
        rows^=bit;
      }
    }
    return Math.max(-12000,Math.min(12000,score))+5;
  }
  function hash(p,s) {
    const lo=(p.hashLo^tLo[s]^sLo[p.g.size])>>>0,hi=(p.hashHi^tHi[s]^sHi[p.g.size])>>>0;
    const ml=(p.mirrorLo^tLo[s]^sLo[p.g.size])>>>0,mh=(p.mirrorHi^tHi[s]^sHi[p.g.size])>>>0;
    const mirrored=mh<hi||(mh===hi&&ml<lo);return {lo:mirrored?ml:lo,hi:mirrored?mh:hi,mirrored};
  }
  const encode=(v,ply)=>v>99888?v+ply:v<-99888?v-ply:v;
  const decode=(v,ply)=>v>99888?v-ply:v<-99888?v+ply:v;
  const pause=()=>new Promise(resolve=>setTimeout(resolve,0));
  async function search(input,turn,budget,maxDepth=100,options={}) {
    const size=options.size||9;validateGravityInput(input,turn,size);
    // Proofs from a previous search are not an authenticated input. Each run
    // imports only the positions supplied by the verified proof store.
    knownProofs.clear();
    const p=position(input,size),side=turn-1,start=performance.now(),end=start+Math.max(20,budget),remaining=p.g.capacity-p.pieces;
    let nodes=0,proofNodes=0,sliceEnd=0,aborted=false,iterationBest=-1,resumedFrom=0;
    let searchingDepth=0,nextProgressAt=start,nextCheckpointAt=start+2000;
    const moveReserve=budget<100?0:options.uninterrupted?Math.min(3000,budget*.1):Math.min(12000,budget*.3);
    const searchEnd=end-moveReserve;
    const gen=++generation&65535;totalSearches++;
    const root=hash(p,side),saved=options.resume?.checkpoint;
    const proofAt=k=>{const proof=knownProofs.get(k.lo);
      if(proof?.hi!==k.hi)return null;
      return k.mirrored&&proof.best>=0?{outcome:proof.outcome,best:size-1-proof.best}:proof;};
    const knownAt=(q,s)=>options.ignoreProofs||!knownProofs.size?null:proofAt(hash(q,s));
    const rememberKnown=(q,s,outcome,best)=>{const k=hash(q,s);
      if(knownProofs.size<65536||knownProofs.has(k.lo))
        knownProofs.set(k.lo,{hi:k.hi,outcome,best:best<0?-1:k.mirrored?size-1-best:best});};
    const encodeBoard=q=>Array.from({length:size},(_,c)=>Array.from({length:q.g.rows},(_,r)=>q.b[c*10+r]).join('')).join('');
    const rootPieces=p.pieces,newProofs=new Map();let proofHits=0;
    function markProof(s,outcome,best=-1,priority=false){
      if(!options.resumable)return;
      rememberKnown(p,s,outcome,best);
      if(!priority&&(p.pieces-rootPieces>4||newProofs.size>=63))return;
      const board=encodeBoard(p);
      newProofs.set((s+1)+':'+board,{size,turn:s+1,board,outcome,best:best>=0?best:null});
    }
    if(options.resumable&&!options.ignoreProofs&&Array.isArray(options.provenPositions))for(const item of options.provenPositions.slice(0,512)){
      if(item?.size!==size||![1,2].includes(item.turn)||![1,-1].includes(item.outcome)||typeof item.board!=='string'||item.board.length!==p.g.capacity||!/^[012]+$/.test(item.board))continue;
      const inputBoard=Array(100).fill(0);for(let c=0;c<size;c++)for(let r=0;r<p.g.rows;r++)inputBoard[c*10+r]=Number(item.board[c*p.g.rows+r]);
      try{validateGravityInput(inputBoard,item.turn,size);}catch{continue;}
      const q=position(inputBoard,size),best=Number.isInteger(item.best)&&item.best>=0&&item.best<size?item.best:-1;
      rememberKnown(q,item.turn-1,item.outcome,best);
    }
    const resumable=options.resumable&&saved?.version===1&&saved.size===size&&saved.turn===turn&&saved.rootLo===root.lo&&saved.rootHi===root.hi&&
      Number.isInteger(saved.depth)&&saved.depth>0&&saved.depth<Math.min(maxDepth,remaining)&&
      saved.depth===options.resume?.depth&&Number.isFinite(options.resume?.score)&&Number.isInteger(options.resume?.best)&&
      options.resume.best>=0&&options.resume.best<size&&p.h[options.resume.best]<p.g.rows&&Array.isArray(saved.entries);
    if(resumable)for(const entry of saved.entries.slice(0,256)) {
      if(!Array.isArray(entry)||entry.length!==6)continue;
      const [lo,hi,value,d,best,flag]=entry;
      if(![lo,hi].every(v=>Number.isInteger(v)&&v>=0&&v<=0xffffffff)||!Number.isInteger(value)||Math.abs(value)>200000||
        !Number.isInteger(d)||d<1||d>remaining||!Number.isInteger(best)||best<0||best>=size||![0,1,2].includes(flag))continue;
      const at=lo&MASK;
      if(depths[at]>d&&keyLo[at]===lo&&keyHi[at]===hi)continue;
      keyLo[at]=lo;keyHi[at]=hi;values[at]=value;depths[at]=d;bests[at]=best;flags[at]=flag;ages[at]=gen;
    }
    function checkpoint(depth) {
      if(!options.resumable||!depth)return null;
      const counts=new Uint32Array(remaining+1);
      for(let i=0;i<SLOTS;i++)if(ages[i]===gen&&depths[i]>0&&depths[i]<=remaining&&bests[i]>=0)counts[depths[i]]++;
      let cutoff=remaining,ties=256;
      for(;cutoff>1&&counts[cutoff]<ties;cutoff--)ties-=counts[cutoff];
      const entries=[];
      for(let i=0;i<SLOTS;i++)if(ages[i]===gen&&depths[i]>=cutoff&&depths[i]<=remaining&&bests[i]>=0){
        if(depths[i]===cutoff&&ties--<=0)continue;
        entries.push([keyLo[i],keyHi[i],values[i],depths[i],bests[i],flags[i]]);
      }
      entries.sort((a,b)=>b[3]-a[3]);
      const priorWork=resumedFrom?(saved.work??options.resume.nodes??0):0;
      return {version:1,size,turn,rootLo:root.lo,rootHi:root.hi,depth,work:priorWork+nodes,entries};
    }
    const moveCols=new Int8Array(MAXPLY*10),moveValues=new Int32Array(MAXPLY*10),killers=new Int8Array(MAXPLY*2),history=new Int32Array(20);killers.fill(-1);
    const scratchOwn=new Int8Array(10),scratchEnemy=new Int8Array(10),rootAllowed=new Uint8Array(size);rootAllowed.fill(1);
    function active(){if(options.cancelled?.()){const e=new Error('Search cancelled');e.name='AbortError';throw e;}}
    function check(){
      if(((nodes+proofNodes)&511)===0){
        const now=performance.now();
        if(now>=sliceEnd)aborted=true;
        else if(options.uninterrupted&&searchingDepth)reportProgress(now);
      }
      return !aborted;
    }
    function store(p,s,depth,v,flag,best,ply) {
      const k=hash(p,s),at=k.lo&MASK;
      if((keyLo[at]!==k.lo||keyHi[at]!==k.hi)&&ages[at]===gen&&depths[at]>depth)return;
      keyLo[at]=k.lo;keyHi[at]=k.hi;depths[at]=depth;values[at]=encode(v,ply);flags[at]=flag;ages[at]=gen;bests[at]=best<0?best:k.mirrored?size-1-best:best;
    }
    function ordered(s,ply,forced,ttBest) {
      const own=s?p.wd:p.wa,enemy=s?p.wa:p.wd,base=ply*10;let n=0,doomed=0;
      // A unique block has already passed the support and legality checks.
      if(forced>=0){moveCols[base]=forced;return 1;}
      const symmetric=ply>0&&forced<0&&p.hashLo===p.mirrorLo&&p.hashHi===p.mirrorHi&&
        p.b.every((cell,i)=>Math.floor(i/10)>=size||cell===p.b[(size-1-Math.floor(i/10))*10+i%10]);
      if(symmetric&&ttBest>=0)ttBest=Math.min(ttBest,size-1-ttBest);
      for(let j=0;j<size;j++){const c=p.g.order[j];
        if(symmetric&&c>Math.floor((size-1)/2))continue;
        const r=p.h[c],i=c*10+r;
        if(r>=p.g.rows||(forced>=0&&c!==forced)||(r<p.g.rows-1&&enemy[i+1])||(!ply&&!rootAllowed[c]))continue;
        // A supported threat above the drop and new lines through the drop
        // count only once per winning square, even at line intersections.
        let target1=r+1<p.g.rows&&own[i+1]?i+1:-1;
        let value=p.g.center[c]*15+history[s*10+c];
        for(let k=0;k<p.g.linkCount[i];k++) {
          const id=p.g.links[i*16+k],a=p.a[id],b=p.d[id],before=line(a,b),after=line(a+(s===0),b+(s===1));
          value+=(s?before-after:after-before)*6;
          const mine=s?b:a,other=s?a:b;
          if(mine===2&&!other) {
            const target=p.empty[id]^i,tc=Math.floor(target/10),tr=target%10;
            if(tr===p.h[tc]+(tc===c?1:0)){
              if(target1>=0&&target1!==target){moveCols[base]=c;return -1;}
              target1=target;value+=1200;
            }else value+=75;
          }
        }
        if(c===killers[ply*2])value+=1600;else if(c===killers[ply*2+1])value+=900;
        if(c===ttBest)value+=1000000;
        if(options.resumable&&ply<=2&&knownProofs.size){
          make(p,c,s);const next=knownAt(p,s^1);unmake(p,c,s);
          if(next?.outcome===1){value=-100000000;doomed++;}
        }
        let at=n++;while(at>0&&moveValues[base+at-1]<value){moveValues[base+at]=moveValues[base+at-1];moveCols[base+at]=moveCols[base+at-1];at--;}
        moveValues[base+at]=value;moveCols[base+at]=c;
      }
      if(doomed&&doomed<n){let kept=0;for(let i=0;i<n;i++)if(moveValues[base+i]!==-100000000){moveCols[base+kept]=moveCols[base+i];moveValues[base+kept++]=moveValues[base+i];}return kept;}
      return n;
    }
    function visit(depth,alpha,beta,s,ply) {
      nodes++;if(!check())return 0;
      let k;
      if(options.resumable&&!options.ignoreProofs&&knownProofs.size){
        const proof=proofAt(k=hash(p,s));
        if(proof){proofHits++;if(!ply&&proof.best>=0)iterationBest=proof.best;
          // The stored proof establishes the outcome, not the mate distance.
          // A ply-dependent score here invents a short mate at the lookup node.
          return proof.outcome>0?99889:-99889;}
      }
      const own=s?p.wd:p.wa,enemy=s?p.wa:p.wd;
      let forced=-1,forcedCount=0;
      if(p.pieces===p.g.capacity)return 0;
      // Only columns containing a winning square can force a response.
      // Full columns have no empty winning squares.
      let unsafe=0;
      for(let cols=p.threatCols;cols;cols&=cols-1){
        const c=31-Math.clz32(cols&-cols),i=c*10+p.h[c];
        if(own[i]){if(!ply)iterationBest=c;if(options.resumable&&ply<4){make(p,c,s);markProof(s^1,-1);unmake(p,c,s);}markProof(s,1,c);return MATE-ply-1;}
        if(enemy[i]){forced=c;forcedCount++;}
        // Never provide support for an opponent win, including a shared
        // winning cell. Cells above it cannot be reached by optimal play.
        if(p.h[c]+1<p.g.rows&&enemy[i+1])unsafe++;
      }

      if(forcedCount>1){if(!ply)iterationBest=forced;markProof(s,-1);return -MATE+ply+2;}
      if(forced>=0&&p.h[forced]<p.g.rows-1&&enemy[forced*10+p.h[forced]+1]){if(!ply)iterationBest=forced;markProof(s,-1);return -MATE+ply+2;}
      if(depth<=0&&forced>=0)depth=1;
      if(ply>=MAXPLY-2)return evaluation(p,s);
      if(unsafe===p.openCols){if(!ply)iterationBest=forced>=0?forced:p.g.order.find(c=>p.h[c]<p.g.rows);markProof(s,-1);return -MATE+ply+2;}
      if(depth<=0)return evaluation(p,s);
      k??=hash(p,s);
      const at=k.lo&MASK,hit=depths[at]>0&&keyLo[at]===k.lo&&keyHi[at]===k.hi;
      let ttBest=hit?(k.mirrored?size-1-bests[at]:bests[at]):-1;
      if(hit&&depths[at]>=depth&&depth>0&&ply) {
        const value=decode(values[at],ply),flag=flags[at];
        if(flag===0)return value;if(flag===1)alpha=Math.max(alpha,value);else beta=Math.min(beta,value);
        if(alpha>=beta)return value;
      }
      const a0=alpha,b0=beta,base=ply*10,n=ordered(s,ply,forced,ttBest);let best=-INF,col=moveCols[base];
      // Every legal reply leaves another immediate win. The support
      // filter above excludes counterwins, so no reply subtree is needed.
      if(n<0){
        if(!ply)iterationBest=col;
        markProof(s,1,col);store(p,s,depth,MATE-ply-3,0,col,ply);
        return MATE-ply-3;
      }
      for(let j=0;j<n;j++) {
        if(!ply&&performance.now()>=sliceEnd&&j){aborted=true;return 0;}
        const c=moveCols[base+j];make(p,c,s);let value;
        try {
          if(!j)value=-visit(depth-1,-beta,-alpha,s^1,ply+1);
          else {value=-visit(depth-1,-alpha-1,-alpha,s^1,ply+1);if(!aborted&&value>alpha&&value<beta)value=-visit(depth-1,-beta,-alpha,s^1,ply+1);}
        } finally {unmake(p,c,s);}
        if(aborted)return 0;
        if(value>best){best=value;col=c;}alpha=Math.max(alpha,value);
        // A certified root win suffices; do not waste time proving shorter mates.
        if(best>99888){markProof(s,1,col);if(!ply){iterationBest=col;store(p,s,depth,best,1,col,0);return best;}}
        if(alpha>=beta){if(forced<0){killers[ply*2+1]=killers[ply*2];killers[ply*2]=c;history[s*10+c]+=depth*depth;}break;}
      }
      if(!ply)iterationBest=col;
      if(best<-99888&&alpha<beta)markProof(s,-1,col);
      store(p,s,depth,best,best<=a0?2:best>=b0?1:0,col,ply);return best;
    }
    // Restricted forcing search proves WINS only. Failure means unknown,
    // never a loss. Every omitted defender move loses to an immediate four.
    let proofRootBest=-1;
    function forcing(s,limit,root=false) {
      proofNodes++;if(!check())return 0;if(limit<=0)return 0;
      const own=s?p.wd:p.wa,enemy=s?p.wa:p.wd;let forced=-1,fc=0;
      for(const c of p.g.order)if(p.h[c]<p.g.rows){const i=c*10+p.h[c];if(own[i]){if(root)proofRootBest=c;return 1;}if(enemy[i]){forced=c;fc++;}}
      if(limit<3||fc>1||p.counts[s]<2)return 0;
      const k=hash(p,s),at=k.lo&PMASK,hit=pDepth[at]&&pLo[at]===k.lo&&pHi[at]===k.hi;
      if(hit) {
        if(pDistance[at]&&pDistance[at]<=limit){if(root)proofRootBest=k.mirrored?size-1-pBest[at]:pBest[at];return pDistance[at];}
        if(!pDistance[at]&&pDepth[at]>=limit)return 0;
      }
      let distance=0,best=-1;
      for(const c of p.g.order)if(p.h[c]<p.g.rows&&(forced<0||c===forced)&&(p.h[c]>=p.g.rows-1||!enemy[c*10+p.h[c]+1])) {
        make(p,c,s);
        let enemyWin=false,winCount=0,block=-1;
        for(const x of p.g.order)if(p.h[x]<p.g.rows){const i=x*10+p.h[x];if(enemy[i])enemyWin=true;if(own[i]){winCount++;block=x;}}
        let value=0;
        try {
          if(!enemyWin&&winCount>1)value=3;
          else if(!enemyWin&&winCount===1){make(p,block,s^1);try{const next=forcing(s,limit-2);if(next)value=next+2;}finally{unmake(p,block,s^1);}}
        } finally {unmake(p,c,s);}
        if(aborted)return 0;
        if(value){distance=value;best=c;break;}
      }
      if(!(pLo[at]===k.lo&&pHi[at]===k.hi&&pDepth[at]&&!distance&&(pDistance[at]||pDepth[at]>limit))){pLo[at]=k.lo;pHi[at]=k.hi;pDepth[at]=limit;pDistance[at]=distance;pBest[at]=best<0?-1:k.mirrored?size-1-best:best;}
      if(root&&distance)proofRootBest=best;return distance;
    }
    function pv(best) {
      const moves=[],colors=[];let s=side,c=best;
      for(let k=0;k<14&&c>=0&&c<size&&p.h[c]<p.g.rows;k++) {
        const win=(s?p.wd:p.wa)[c*10+p.h[c]]>0;moves.push(c);colors.push(s);make(p,c,s);s^=1;if(win)break;
        const own=[],enemy=[];if(threats(p,s,own))c=own[0];else if(threats(p,s^1,enemy))c=enemy[0];
        else {const key=hash(p,s),t=key.lo&MASK,q=key.lo&PMASK;if(pDepth[q]&&pLo[q]===key.lo&&pHi[q]===key.hi&&pDistance[q])c=key.mirrored?size-1-pBest[q]:pBest[q];else if(depths[t]>0&&keyLo[t]===key.lo&&keyHi[t]===key.hi)c=key.mirrored?size-1-bests[t]:bests[t];else break;}
      }
      for(let k=moves.length-1;k>=0;k--)unmake(p,moves[k],colors[k]);return moves;
    }
    const candidateColumns=p.g.order.filter(c=>p.h[c]<p.g.rows);
    const symmetricRoot=Array.from({length:Math.floor(size/2)},(_,c)=>c).every(c=>
      Array.from({length:p.g.rows},(_,r)=>r).every(r=>p.b[c*10+r]===p.b[(size-1-c)*10+r]));
    const searchColumns=symmetricRoot?candidateColumns.filter(c=>c<=Math.floor((size-1)/2)):candidateColumns;
    const byColumn=new Map();
    for(const c of candidateColumns){make(p,c,side);try{byColumn.set(c,{column:c,score:-evaluation(p,side^1),depth:0,proven:false});}finally{unmake(p,c,side);}}
    if(options.resumable&&!options.ignoreProofs&&Array.isArray(options.resume?.moveScores))for(const move of options.resume.moveScores){
      if(!Number.isInteger(move?.column)||!byColumn.has(move.column)||!Number.isInteger(move.depth)||move.depth<0||move.depth>remaining||
        !Number.isFinite(move.score))continue;
      const c=symmetricRoot?Math.min(move.column,size-1-move.column):move.column,old=byColumn.get(c);
      if(move.proven&&move.score< -99888&&move.certificate==='opponent-forcing-threat'&&Number.isInteger(move.reply)){
        make(p,move.column,side);
        let verified=false;
        try{verified=gravityForcingClaim(p.b,3-turn,size,-move.score+1,move.reply);}
        finally{unmake(p,move.column,side);}
        if(verified){byColumn.set(c,{column:c,score:move.score,depth:move.depth,proven:true,
          certificate:move.certificate,reply:symmetricRoot&&move.column!==c?size-1-move.reply:move.reply});continue;}
      }
      if(old.proven||Math.abs(move.score)>99888)continue;
      if(move.depth>old.depth||move.depth===old.depth&&move.column===c)byColumn.set(c,{column:c,score:move.score,depth:move.depth,proven:false});
    }
    const snapshotMoves=()=>candidateColumns.map(c=>({...byColumn.get(symmetricRoot?Math.min(c,size-1-c):c),column:c}));
    let ownCount=threats(p,side,scratchOwn),enemyCount=threats(p,side^1,scratchEnemy);
    const forcedLosses=new Map();
    function refreshKnownMoves(){
      for(const c of searchColumns){
        const immediateWin=!!(side?p.wd:p.wa)[c*10+p.h[c]];
        make(p,c,side);
        try {
          const known=knownAt(p,side^1),enemyMoves=new Int8Array(10),ownMoves=new Int8Array(10);
          const enemyWins=threats(p,side^1,enemyMoves),ownWins=threats(p,side,ownMoves);
          if(immediateWin)byColumn.set(c,{column:c,score:99999,depth:1,proven:true});
          else if(known?.outcome===1)byColumn.set(c,{column:c,score:-99889,depth:0,proven:true});
          else if(known?.outcome===-1)byColumn.set(c,{column:c,score:99889,depth:0,proven:true});
          else if(enemyWins){markProof(side^1,1,enemyMoves[0]);byColumn.set(c,{column:c,score:-99998,depth:2,proven:true});}
          else if(forcedLosses.has(c)){
            const forced=forcedLosses.get(c);
            byColumn.set(c,{column:c,score:-MATE+forced.distance,depth:forced.distance,proven:true,
              certificate:'opponent-forcing-threat',reply:forced.reply});
          }else if(ownWins>1)byColumn.set(c,{column:c,score:99997,depth:3,proven:true});
        } finally {unmake(p,c,side);}
      }
    }
    refreshKnownMoves();
    let result={best:candidateColumns[0]??-1,score:0,depth:0,reason:enemyCount===1?2:0,proven:false,pv:[],turn,size,engine:'js',revision:'2',proofNodes:0,moveScores:snapshotMoves()};
    function reportProgress(now,force=false,note){
      if(options.quiet||!options.progress||!force&&now<nextProgressAt)return;
      nextProgressAt=now+125;
      const save=options.resumable&&result.depth>0&&!result.proven&&!result.forcedMove&&now>=nextCheckpointAt;
      if(save)nextCheckpointAt=now+5000;
      options.progress({...result,nodes:nodes+proofNodes,proofNodes,elapsed:now-start,searchingDepth,note,
        ...(save?{checkpoint:checkpoint(result.depth)}:{})});
    }
    if(!resumable&&!options.quiet)options.progress?.({...result,nodes:0,elapsed:performance.now()-start});
    if(won(p,0)||won(p,1))return {...result,best:-1,reason:-2,nodes:0,elapsed:performance.now()-start};
    const rootProof=options.resumable&&knownAt(p,side);
    if(rootProof){proofHits++;const best=rootProof.best>=0?rootProof.best:result.best;
      // A stored outcome has no mate distance. Keep it in the proven score band,
      // but never present it as a one-move win or two-move loss.
      return {...result,best,score:rootProof.outcome>0?99889:-99889,depth:0,reason:7,proven:true,pv:[best],nodes:0,elapsed:performance.now()-start,proofHits,provenPositions:[]};}
    if(ownCount){result={...result,best:scratchOwn[0],score:99999,depth:1,reason:1,proven:true};}
    else if(result.best<0)result={...result,proven:true};
    else if(enemyCount>1)result={...result,best:scratchEnemy[0],score:-99998,depth:2,reason:3,proven:true};
    else {
      const enemy=side?p.wa:p.wd;for(let c=0;c<size;c++)if(p.h[c]>=p.g.rows||(enemyCount===1&&c!==scratchEnemy[0])||(p.h[c]<p.g.rows-1&&enemy[c*10+p.h[c]+1]))rootAllowed[c]=0;
      const symmetric=Array.from({length:Math.floor(size/2)},(_,c)=>c).every(c=>{
        for(let r=0;r<p.g.rows;r++)if(p.b[c*10+r]!==p.b[(size-1-c)*10+r])return false;
        return true;
      });
      const safeCount=p.g.order.filter(c=>rootAllowed[c]).length;
      if(symmetric)for(let c=Math.ceil(size/2);c<size;c++)rootAllowed[c]=0;
      let safe=p.g.order.filter(c=>rootAllowed[c]);
      const knownChildren=options.resumable?safe.map(c=>{make(p,c,side);const proof=knownAt(p,side^1);unmake(p,c,side);return proof;}):[];
      const knownWin=safe.find((c,i)=>knownChildren[i]?.outcome===-1);
      if(!safe.length)result={...result,best:enemyCount?scratchEnemy[0]:result.best,score:-99998,depth:2,reason:3,proven:true};
      else if(knownWin!==undefined){proofHits++;result={...result,best:knownWin,score:99889,depth:0,reason:7,proven:true};}
      else if(knownChildren.length&&knownChildren.every(proof=>proof?.outcome===1)){
        proofHits+=knownChildren.length;result={...result,best:safe[0],score:-99889,depth:0,reason:7,proven:true};
      }
      else if(options.quickDecisions&&safe.length===1&&safeCount===1) {
        result={...result,best:safe[0],score:0,depth:2,reason:enemyCount===1?2:6,proven:false,forcedMove:true,decision:'unique-nonlosing'};
        nodes=1;
      }
      else {
        for(let i=0;i<safe.length;i++)if(knownChildren[i]?.outcome===1)rootAllowed[safe[i]]=0;
        safe=safe.filter(c=>rootAllowed[c]);
        result.best=safe[0];result.score=evaluation(p,side);
        const tacticalEnd=Math.min(end,start+Math.min(1000,budget*.18)),tasks=[];
        const resumeAllowed=resumable&&!!rootAllowed[options.resume.best];
        if(options.tactical!==false&&!resumeAllowed){for(const limit of [3,5,7,9,11,13,15])tasks.push({limit});for(const c of safe)tasks.push({col:c,limit:11});}
        let ti=0;const losing=new Int16Array(size);losing.fill(0);
        while(ti<tasks.length&&performance.now()<tacticalEnd&&!result.proven) {
          active();sliceEnd=Math.min(tacticalEnd,performance.now()+22);aborted=false;
          while(ti<tasks.length&&!aborted&&performance.now()<sliceEnd) {
            const task=tasks[ti];proofRootBest=-1;let distance;
            if(task.col===undefined) {
              distance=forcing(side,task.limit,true);
              if(distance&&!aborted)result={...result,best:proofRootBest,score:MATE-distance,depth:distance,reason:5,proven:true,certificate:'forcing-threat'};
            } else {make(p,task.col,side);try{distance=forcing(side^1,task.limit,true);}finally{unmake(p,task.col,side);}
              if(distance&&!aborted){losing[task.col]=distance+1;forcedLosses.set(task.col,{distance:distance+1,reply:proofRootBest});}}
            if(!aborted)ti++;if(result.proven)break;
          }
          reportProgress(performance.now(),false,'連続脅威・強制勝ち筋を検証中');
          if(ti<tasks.length&&!result.proven){await pause();active();}
        }
        if(!result.proven) {
          const unknown=safe.filter(c=>!losing[c]);
          if(unknown.length){for(const c of safe)if(losing[c])rootAllowed[c]=0;result.best=unknown[0];if(options.quickDecisions&&unknown.length===1&&safe.length>1&&(!symmetric||safeCount===safe.length))result={...result,score:0,depth:0,reason:6,forcedMove:true,decision:'only-unrefuted'};}
          else {const best=safe.reduce((a,c)=>losing[c]>losing[a]?c:a,safe[0]);result={...result,best,score:-MATE+losing[best],depth:losing[best],reason:3,proven:true,certificate:'all-replies-forcing-loss'};}
        }
        refreshKnownMoves();result.moveScores=snapshotMoves();
        resumedFrom=resumeAllowed?saved.depth:0;
        let depth=resumeAllowed?saved.depth+1:1,lastScore=resumeAllowed?options.resume.score:result.score;
        if(resumeAllowed)result={...result,best:options.resume.best,score:lastScore,depth:saved.depth,pv:options.resume.pv||[options.resume.best]};
        while(!result.proven&&!result.forcedMove&&depth<=Math.min(maxDepth,remaining)&&performance.now()<searchEnd) {
          // A dedicated Worker can report from within the recursive search.
          // Only the main-thread fallback needs to unwind to yield the UI.
          active();sliceEnd=options.uninterrupted?searchEnd:Math.min(searchEnd,performance.now()+24);aborted=false;
          while(!aborted&&!result.proven&&depth<=Math.min(maxDepth,remaining)&&performance.now()<sliceEnd) {
            searchingDepth=depth;
            let alpha=-INF,beta=INF;
            if(depth>=4&&Math.abs(lastScore)<99888){alpha=lastScore-90;beta=lastScore+90;}
            let score=visit(depth,alpha,beta,side,0);
            if(!aborted&&score<=99888&&(score<=alpha||score>=beta))score=visit(depth,-INF,INF,side,0);
            if(aborted)break;
            result={...result,best:iterationBest,score,depth,proven:Math.abs(score)>99888||depth>=remaining};lastScore=score;
            if(result.proven&&score>99888)result.reason=5;result.pv=pv(result.best);depth++;
            searchingDepth=result.proven||depth>maxDepth?0:depth;
            reportProgress(performance.now(),true);
          }
          reportProgress(performance.now());
          if(!options.uninterrupted&&!result.proven&&performance.now()<searchEnd){await pause();active();}
        }
      }
    }
    searchingDepth=0;
    active();result.pv=result.forcedMove?[result.best]:pv(result.best);
    if(result.proven&&Math.abs(result.score)>99888&&!gravityShortMateClaim(input,turn,size,result.score,result.best)){
      if(!options._shortMateRetry)return createStrongJavaScriptEngine().search(input,turn,budget,maxDepth,
        {...options,resume:null,provenPositions:[],ignoreProofs:true,tactical:false,_shortMateRetry:true});
      result={...result,score:evaluation(p,side),proven:false,reason:0,certificate:null};
    }
    // Full-window child searches deepen each candidate independently. A
    // completed value survives a partial round, interruption, and resumption.
    if(result.best>=0){
      refreshKnownMoves();result.moveScores=snapshotMoves();
      const moveEnd=Math.min(end,performance.now()+Math.max(25,moveReserve));
      for(let d=1;d<=Math.min(maxDepth,remaining,Math.max(2,result.depth));d++){
        let completed=true;
        for(const c of searchColumns){
          active();if(performance.now()>=moveEnd){completed=false;break;}
          if(byColumn.get(c).proven||byColumn.get(c).depth>=d)continue;
          make(p,c,side);sliceEnd=moveEnd;aborted=false;
          let value;try{value=-visit(d-1,-INF,INF,side^1,1);}finally{unmake(p,c,side);}
          if(aborted){completed=false;break;}
          // Do not turn an unverified mate-range score into a certain result.
          if(Math.abs(value)<=99888){byColumn.set(c,{column:c,score:value,depth:d,proven:false});
            result.moveScores=snapshotMoves();
            reportProgress(performance.now(),false,'候補手ごとの評価を更新中');}
        }
        if(!completed)break;
        if(d<Math.min(maxDepth,remaining,Math.max(2,result.depth))){await pause();active();}
      }
    }
    result.moveScores=snapshotMoves();
    if(options.resumable&&result.reason===1&&result.best>=0){make(p,result.best,side);markProof(side^1,-1);unmake(p,result.best,side);}
    if(result.proven&&!result.forcedMove&&Math.abs(result.score)>99888)markProof(side,Math.sign(result.score),result.best,true);
    return {...result,nodes:nodes+proofNodes,proofNodes,elapsed:performance.now()-start,
      ...(options.resumable?{checkpoint:!result.proven&&!result.forcedMove?checkpoint(result.depth):null,resumedFrom,proofHits,provenPositions:[...newProofs.values()]}:{})};
  }
  return {search,info:()=>({tableEntries:SLOTS,proofEntries:PSLOTS,totalSearches})};
}
