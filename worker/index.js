// The build replaces this page map with the generated, self-contained HTML.
const pages=__PAGES__;
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
const height=size=>size===7?6:9;
const D1_MAX_BOUND_PARAMETERS=100;
const mirrorBoard=(board,size)=>Array.from({length:size},(_,c)=>board.slice((size-1-c)*height(size),(size-c)*height(size))).join('');
const mirrorResult=(result,size)=>result&&({...result,best:size-1-result.best,pv:result.pv?.map(c=>size-1-c),moveScores:result.moveScores?.map(move=>({...move,column:size-1-move.column,
  ...(Number.isInteger(move.reply)?{reply:size-1-move.reply}:{})}))});
function mergeMoveScores(size,board,...groups){
  const symmetric=mirrorBoard(board,size)===board,chosen=new Map(),rows=height(size);
  for(const group of groups)for(const move of group||[]){
    const c=move?.column;
    if(!Number.isInteger(c)||c<0||c>=size||board[c*rows+rows-1]!=='0'||
      !(move.score===null||Number.isFinite(move.score))||!Number.isInteger(move.depth)||move.depth<0)continue;
    const column=symmetric?Math.min(c,size-1-c):c,old=chosen.get(column);
    if(!old||old.score===null&&move.score!==null||Number(!!move.proven)>Number(!!old.proven)||!!move.proven===!!old.proven&&
      (move.depth>old.depth||move.depth===old.depth&&c===column)){
      chosen.set(column,{...move,column,...(symmetric&&c!==column&&Number.isInteger(move.reply)?{reply:size-1-move.reply}:{})});
    }
  }
  return Array.from({length:size},(_,c)=>{
    const source=chosen.get(symmetric?Math.min(c,size-1-c):c);
    return source&&{...source,column:c,...(symmetric&&c>Math.floor((size-1)/2)&&Number.isInteger(source.reply)?{reply:size-1-source.reply}:{})};
  }).filter(Boolean);
}
function position(size,turn,board){
  if(![7,9].includes(size)||![1,2].includes(turn)||typeof board!=='string'||board.length!==size*height(size)||!/^[012]+$/.test(board))return null;
  for(let c=0;c<size;c++){let gap=false;for(let r=0;r<height(size);r++){const cell=board[c*height(size)+r];if(cell==='0')gap=true;else if(gap)return null;}}
  return `${size}:${turn}:${board}`;
}
function normalizedResult(value,size,board,turn){
  if(!value||!Number.isInteger(value.best)||value.best<0||value.best>=size||board[value.best*height(size)+height(size)-1]!=='0'||
    !Number.isFinite(value.score)||Math.abs(value.score)>200000||Math.abs(value.score)>99888&&!value.proven||
    !Number.isInteger(value.depth)||value.depth<0||value.depth>size*height(size))return null;
  const number=(v,max)=>Number.isFinite(v)?Math.max(0,Math.min(max,Math.round(v))):0;
  const seen=new Set(),moveScores=[];
  for(const move of Array.isArray(value.moveScores)?value.moveScores.slice(0,size):[]){
    if(!Number.isInteger(move?.column)||move.column<0||move.column>=size||seen.has(move.column)||board[move.column*height(size)+height(size)-1]!=='0')continue;
    seen.add(move.column);
    let score=move.score===null?null:Number.isInteger(move.score)&&Math.abs(move.score)<=200000?move.score:null;
    let proven=false;
    if(score!==null&&Math.abs(score)>99888&&move.proven){
      if(score>0&&100000-score<=5)proven=shortMateClaim(board,size,turn,{score,best:move.column});
      if(score===-99998){
        const rows=height(size),cells=board.split('');let row=0;while(row<rows&&cells[move.column*rows+row]!=='0')row++;
        if(row<rows){cells[move.column*rows+row]=String(turn);
          const child=cells.join(''),opponent=3-turn;
          proven=Array.from({length:size},(_,c)=>c).some(c=>shortMateClaim(child,size,opponent,{score:99999,best:c}));
        }
      }
    }
    if(score!==null&&Math.abs(score)>99888&&!proven)score=null;
    moveScores.push({column:move.column,score,depth:Number.isInteger(move.depth)?Math.max(0,Math.min(size*height(size),move.depth)):0,proven});
  }
  return {best:value.best,score:value.score,depth:value.depth,proven:!!value.proven,forcedMove:!!value.forcedMove,interrupted:!!value.interrupted,moveScores,
    nodes:number(value.nodes,1e10),proofNodes:number(value.proofNodes,1e10),elapsed:number(value.elapsed,3600000),
    pv:Array.isArray(value.pv)?value.pv.slice(0,42).filter(c=>Number.isInteger(c)&&c>=0&&c<size):[],
    reason:Number.isInteger(value.reason)?value.reason:0,turn:Number.isInteger(value.turn)?value.turn:undefined,
    certificate:typeof value.certificate==='string'?value.certificate.slice(0,180):undefined};
}
function normalizedCheckpoint(value,size,turn,result){
  if(!value||value.version!==1||value.size!==size||value.turn!==turn||value.depth!==result.depth||
    value.depth<1||!Array.isArray(value.entries)||value.entries.length>256||
    ![value.rootLo,value.rootHi].every(v=>Number.isInteger(v)&&v>=0&&v<=0xffffffff))return null;
  const entries=[];
  for(const entry of value.entries){
    if(!Array.isArray(entry)||entry.length!==6)return null;
    const [lo,hi,score,depth,best,flag]=entry;
    if(![lo,hi].every(v=>Number.isInteger(v)&&v>=0&&v<=0xffffffff)||!Number.isInteger(score)||Math.abs(score)>200000||
      !Number.isInteger(depth)||depth<1||depth>size*height(size)||!Number.isInteger(best)||best<0||best>=size||![0,1,2].includes(flag))return null;
    entries.push(entry);
  }
  const work=Number.isSafeInteger(value.work)&&value.work>=0?value.work:result.nodes;
  return {version:1,size,turn,rootLo:value.rootLo,rootHi:value.rootHi,depth:value.depth,work,entries};
}
function four(board,size,color){
  const rows=height(size);
  for(let c=0;c<size;c++)for(let r=0;r<rows;r++)for(const [dc,dr] of [[1,0],[0,1],[1,1],[1,-1]]){
    if(Array.from({length:4},(_,k)=>[c+k*dc,r+k*dr]).every(([x,y])=>x>=0&&x<size&&y>=0&&y<rows&&board[x*rows+y]===String(color)))return true;
  }
  return false;
}
function shortMateClaim(board,size,turn,result){
  const score=result.score;
  if(Math.abs(score)<=99888)return true;
  const distance=100000-Math.abs(score);
  if(!Number.isInteger(distance)||distance<1)return false;
  if(distance>5)return true;
  const rows=height(size),b=Array(100).fill(0),heights=Array(size).fill(0);
  for(let c=0;c<size;c++)for(let r=0;r<rows;r++){
    const value=Number(board[c*rows+r]);b[c*10+r]=value;if(value)heights[c]++;
  }
  function wonAt(c,r,s){
    for(const [dc,dr] of [[1,0],[0,1],[1,1],[1,-1]]){
      let count=1;
      for(const sign of [-1,1])for(let k=1;k<4;k++){
        const x=c+sign*k*dc,y=r+sign*k*dr;
        if(x<0||x>=size||y<0||y>=rows||b[x*10+y]!==s)break;
        count++;
      }
      if(count>=4)return true;
    }
    return false;
  }
  function play(c,s,left){
    const r=heights[c]++,at=c*10+r;b[at]=s;
    const value=wonAt(c,r,s)?1:left>1?-solve(3-s,left-1):0;
    b[at]=0;heights[c]--;return value;
  }
  function solve(s,left){
    let legal=false,unknown=false;
    for(let c=0;c<size;c++)if(heights[c]<rows){
      legal=true;const value=play(c,s,left);
      if(value===1)return 1;
      if(value===0)unknown=true;
    }
    return !legal||unknown?0:-1;
  }
  if(score>0)return Number.isInteger(result.best)&&result.best>=0&&result.best<size&&heights[result.best]<rows&&play(result.best,turn,distance)===1;
  return solve(turn,distance)===-1;
}
function normalizedProof(value){
  const size=value?.size,turn=value?.turn,board=value?.board,outcome=value?.outcome;
  const key=position(size,turn,board);
  if(!key||![1,-1].includes(outcome))return null;
  const best=value.best==null?null:value.best;
  if(best!==null&&(!Number.isInteger(best)||best<0||best>=size||board[best*height(size)+height(size)-1]!=='0'))return null;
  const winner=forEachWinner(board,size);
  if(winner===3||winner===turn||winner&&outcome!==-1)return null;
  return {key,size,turn,board,outcome,best,pieces:board.replaceAll('0','').length};
}
function forEachWinner(board,size){const orange=four(board,size,1),cyan=four(board,size,2);return orange&&cyan?3:orange?1:cyan?2:0;}
function nextPositions(proof){
  const rows=height(proof.size),children=[];
  for(let c=0;c<proof.size;c++){
    let r=0;while(r<rows&&proof.board[c*rows+r]!=='0')r++;
    if(r>=rows)continue;
    const at=c*rows+r,board=proof.board.slice(0,at)+proof.turn+proof.board.slice(at+1);
    children.push({column:c,board,key:position(proof.size,3-proof.turn,board),winner:forEachWinner(board,proof.size)});
  }
  return children;
}
async function verifiedOutcome(db,size,turn,board){
  const rows=height(size),mirror=Array.from({length:size},(_,c)=>board.slice((size-1-c)*rows,(size-c)*rows)).join('');
  const result=await db.prepare('SELECT outcome FROM proven_positions WHERE verified=1 AND position_key IN (?, ?) LIMIT 1')
    .bind(position(size,turn,board),position(size,turn,mirror)).first();
  return result?.outcome||null;
}
async function certifiedResult(db,size,turn,board,result){
  if(!result.proven||Math.abs(result.score)<=99888)return true;
  if(forEachWinner(board,size))return false;
  const distance=100000-Math.abs(result.score);
  if(!Number.isInteger(distance)||distance<1)return false;
  if(result.reason===7){
    if(await verifiedOutcome(db,size,turn,board)!==Math.sign(result.score))return false;
    result.score=result.score>0?99889:-99889;result.depth=0;return true;
  }
  if(distance<=5)return shortMateClaim(board,size,turn,result);
  if(result.score>0&&result.certificate==='forcing-threat'){
    const unpacked=Array(100).fill(0),rows=height(size);
    for(let c=0;c<size;c++)for(let r=0;r<rows;r++)unpacked[c*10+r]=Number(board[c*rows+r]);
    return gravityForcingClaim(unpacked,turn,size,result.score,result.best);
  }
  // A verified position establishes only the outcome, never the distance.
  if(await verifiedOutcome(db,size,turn,board)===Math.sign(result.score)){
    result.score=result.score>0?99889:-99889;result.reason=7;result.depth=0;return true;
  }
  return false;
}
function verifyProof(proof,children,known){
  const winner=forEachWinner(proof.board,proof.size);
  if(winner)return {outcome:winner===proof.turn?1:-1,best:null};
  const outcomes=children.map(child=>child.winner
    ?child.winner===proof.turn?-1:1
    :known.get(child.key));
  const winning=outcomes.indexOf(-1);
  if(winning>=0)return {outcome:1,best:children[winning].column};
  if(children.length&&outcomes.every(value=>value===1))return {outcome:-1,best:proof.best};
  return null;
}
const application = {
  async fetch(request,env){
    const url=new URL(request.url),path=url.pathname;
    if(path==='/api/analysis/children'){
      if(!env.DB)return json({error:'Database unavailable'},503);
      if(request.method!=='GET')return new Response('Method not allowed',{status:405,headers:{allow:'GET'}});
      const size=Number(url.searchParams.get('size')),turn=Number(url.searchParams.get('turn')),board=url.searchParams.get('board');
      if(!position(size,turn,board))return json({error:'Invalid position'},400);
      const children=nextPositions({size,turn,board});
      if(!children.length)return json({proofs:[]});
      const lookup=[...new Set(children.flatMap(child=>[child.key,position(size,3-turn,mirrorBoard(child.board,size))]))];
      const found=await env.DB.prepare('SELECT position_key, outcome, best FROM proven_positions WHERE verified=1 AND outcome=1 AND position_key IN ('+lookup.map(()=>'?').join(',')+')')
        .bind(...lookup).all();
      const byKey=new Map((found.results||[]).map(row=>[row.position_key,row]));
      const proofs=[];
      for(const child of children){
        const proof=byKey.get(child.key),mirrored=byKey.get(position(size,3-turn,mirrorBoard(child.board,size)));
        if(proof||mirrored)proofs.push({size,turn:3-turn,board:child.board,outcome:1,
          best:proof?proof.best:mirrored.best==null?null:size-1-mirrored.best});
      }
      return json({proofs});
    }
    if(path==='/api/proofs'){
      if(!env.DB)return json({error:'Database unavailable'},503);
      if(request.method==='GET'){
        const size=Number(url.searchParams.get('size')),turn=Number(url.searchParams.get('turn')),board=url.searchParams.get('board');
        if(!position(size,turn,board))return json({error:'Invalid position'},400);
        const rows=height(size),pieces=board.replaceAll('0','').length,maxPly=Math.min(size*rows,Math.max(0,Number(url.searchParams.get('maxPly'))||32));
        const lookup=async input=>{
          const conditions=[],args=[size,pieces,Math.min(size*rows,pieces+maxPly),pieces,turn,3-turn];
          for(let c=0;c<size;c++){const prefix=input.slice(c*rows,c*rows+rows).replace(/0+$/,'');if(prefix){conditions.push('substr(board, ?, ?) = ?');args.push(c*rows+1,prefix.length,prefix);}}
          const sql='SELECT size, turn, board, outcome, best FROM proven_positions WHERE verified=1 AND size=? AND pieces BETWEEN ? AND ? AND turn=CASE WHEN (pieces-?)%2=0 THEN ? ELSE ? END'+
            (conditions.length?' AND '+conditions.join(' AND '):'')+' ORDER BY pieces ASC LIMIT 512';
          return (await env.DB.prepare(sql).bind(...args).all()).results||[];
        };
        const reflected=mirrorBoard(board,size),direct=await lookup(board),reverse=reflected===board?[]:await lookup(reflected);
        const proofs=new Map(direct.map(p=>[p.turn+':'+p.board,p]));
        for(const proof of reverse){const item={...proof,board:mirrorBoard(proof.board,size),best:proof.best==null?null:size-1-proof.best};proofs.set(item.turn+':'+item.board,item);}
        return json({proofs:[...proofs.values()].slice(0,512)});
      }
      if(request.method==='POST'){
        let data;try{const body=await request.text();if(body.length>40000)return json({error:'Too large'},413);data=JSON.parse(body);}catch{return json({error:'Invalid JSON'},400);}
        if(!Array.isArray(data?.proofs)||data.proofs.length>128)return json({error:'Invalid batch'},400);
        const proofs=data.proofs.map(normalizedProof);
        if(proofs.some(x=>!x))return json({error:'Invalid proof'},400);
        const descendants=proofs.map(nextPositions),keys=[...new Set(descendants.flat().map(child=>child.key))],known=new Map();
        for(let i=0;i<keys.length;i+=D1_MAX_BOUND_PARAMETERS){const chunk=keys.slice(i,i+D1_MAX_BOUND_PARAMETERS);
          const rows=await env.DB.prepare('SELECT position_key, outcome FROM proven_positions WHERE verified=1 AND position_key IN ('+chunk.map(()=>'?').join(',')+')').bind(...chunk).all();
          for(const row of rows.results||[])known.set(row.position_key,row.outcome);
        }
        const sorted=proofs.map((item,i)=>({item,children:descendants[i]})).sort((a,b)=>b.item.pieces-a.item.pieces),records=[];
        for(const {item,children} of sorted){const checked=verifyProof(item,children,known);
          const verified=checked?.outcome===item.outcome?1:0,best=verified?checked.best:item.best;
          if(verified)known.set(item.key,item.outcome);
          if(!verified)continue;
          records.push(env.DB.prepare(`INSERT INTO proven_positions
            (position_key, size, turn, board, pieces, outcome, best, verified, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(position_key) DO UPDATE SET
            outcome=CASE WHEN excluded.verified=1 AND proven_positions.verified=0 THEN excluded.outcome ELSE proven_positions.outcome END,
            best=CASE WHEN excluded.verified=1 AND proven_positions.verified=0 THEN excluded.best ELSE proven_positions.best END,
            verified=MAX(proven_positions.verified, excluded.verified)`)
            .bind(item.key,item.size,item.turn,item.board,item.pieces,item.outcome,best,verified));
        }
        if(records.length)await env.DB.batch(records);
        return json({saved:proofs.length,verified:sorted.filter(({item})=>known.get(item.key)===item.outcome).length});
      }
      return new Response('Method not allowed',{status:405,headers:{allow:'GET, POST'}});
    }
    if(path==='/api/manual-moves'){
      if(!env.DB)return json({error:'Database unavailable'},503);
      const input=request.method==='GET'?Object.fromEntries(url.searchParams):await (async()=>{
        try{const body=await request.text();return body.length<=2000?JSON.parse(body):null;}catch{return null;}
      })();
      const size=Number(input?.size),turn=Number(input?.turn),board=input?.board;
      const supplied=position(size,turn,board);
      if(!supplied||four(board,size,1)||four(board,size,2)||!board.includes('0'))return json({error:'Invalid position'},400);
      const reflected=mirrorBoard(board,size),flipped=reflected<board,canonical=flipped?reflected:board;
      const key=position(size,turn,canonical),symmetric=canonical===mirrorBoard(canonical,size);
      if(request.method==='GET'){
        const rows=await env.DB.prepare('SELECT column, mark FROM manual_move_marks WHERE position_key = ?').bind(key).all();
        const marks=[];
        for(const row of rows.results||[]){
          if(!['win','loss'].includes(row.mark)||!Number.isInteger(row.column))continue;
          const column=flipped?size-1-row.column:row.column;
          marks.push({column,mark:row.mark});
          if(symmetric&&column!==size-1-column)marks.push({column:size-1-column,mark:row.mark});
        }
        return json({marks:marks.sort((a,b)=>a.column-b.column)});
      }
      if(request.method==='PUT'){
        const column=Number(input.column),mark=input.mark;
        if(!Number.isInteger(column)||column<0||column>=size||board[column*height(size)+height(size)-1]!=='0'||
          !['win','loss',null].includes(mark))return json({error:'Invalid mark'},400);
        const oriented=flipped?size-1-column:column,stored=symmetric?Math.min(oriented,size-1-oriented):oriented;
        if(mark===null)await env.DB.prepare('DELETE FROM manual_move_marks WHERE position_key = ? AND column = ?').bind(key,stored).run();
        else await env.DB.prepare(`INSERT INTO manual_move_marks (position_key, column, mark, updated_at)
          VALUES (?, ?, ?, CURRENT_TIMESTAMP) ON CONFLICT(position_key, column)
          DO UPDATE SET mark=excluded.mark, updated_at=CURRENT_TIMESTAMP`).bind(key,stored,mark).run();
        return json({saved:true});
      }
      return new Response('Method not allowed',{status:405,headers:{allow:'GET, PUT'}});
    }
    if(path==='/api/analysis'){
      if(!env.DB)return json({error:'Database unavailable'},503);
      if(request.method==='GET'){
        const size=Number(url.searchParams.get('size')),turn=Number(url.searchParams.get('turn')),board=url.searchParams.get('board');
        const key=position(size,turn,board);if(!key)return json({error:'Invalid position'},400);
        const reflected=mirrorBoard(board,size),keys=[key];
        if(reflected!==board)keys.push(position(size,turn,reflected));
        const records=await Promise.all(keys.map(async lookup=>({lookup,
          row:await env.DB.prepare('SELECT result, requested_depth, budget FROM analysis_cache WHERE position_key = ?').bind(lookup).first(),
          saved:await env.DB.prepare('SELECT result FROM analysis_checkpoints WHERE position_key = ?').bind(lookup).first()
        })));
        const perMove=await env.DB.prepare('SELECT position_key, column, result FROM move_evaluations WHERE position_key IN ('+keys.map(()=>'?').join(',')+')')
          .bind(...keys).all();
        const storedMoves=(perMove.results||[]).flatMap(row=>{try{
          const move=JSON.parse(row.result);return [{...move,column:row.position_key===key?row.column:size-1-row.column,
            ...(row.position_key!==key&&Number.isInteger(move.reply)?{reply:size-1-move.reply}:{})}];
        }catch{return [];}});
        let candidates=records.flatMap(record=>{
          if(!record.row)return [];
          try{const result=JSON.parse(record.row.result),source=record.lookup===key?board:reflected;
            return shortMateClaim(source,size,turn,result)?[{...record,result,source}]:[];
          }catch{return [];}
        });
        const checks=await Promise.all(candidates.map(c=>certifiedResult(env.DB,size,turn,c.source,c.result)));
        candidates=candidates.filter((_,i)=>checks[i]);
        if(!candidates.length)return json(null,404);
        candidates.sort((a,b)=>Number(!!b.result.proven||!!b.result.forcedMove)-Number(!!a.result.proven||!!a.result.forcedMove)||b.result.depth-a.result.depth||b.row.budget-a.row.budget);
        const chosen=candidates[0],result=chosen.lookup===key?chosen.result:mirrorResult(chosen.result,size);
        result.moveScores=mergeMoveScores(size,board,result.moveScores,storedMoves);
        // Historical cache entries used a mate-in-one score for a stored
        // outcome whose distance is unknown. Correct these on read as well.
        const resumable=records.flatMap(record=>{
          if(!record.saved)return [];
          try{const resume=JSON.parse(record.saved.result),source=record.lookup===key?board:reflected;
            return resume.checkpoint&&shortMateClaim(source,size,turn,resume)?[{resume,lookup:record.lookup}]:[];
          }catch{return [];}
        }).sort((a,b)=>b.resume.depth-a.resume.depth)[0];
        const resume=resumable?(resumable.lookup===key?resumable.resume:mirrorResult(resumable.resume,size)):null;
        if(resume)resume.moveScores=mergeMoveScores(size,board,resume.moveScores,result.moveScores,storedMoves);
        return json({result,requestedDepth:chosen.row.requested_depth,budget:chosen.row.budget,resume});
      }
      if(request.method==='PUT'){
        let data;try{const body=await request.text();if(body.length>50000)return json({error:'Too large'},413);data=JSON.parse(body);}catch{return json({error:'Invalid JSON'},400);}
        const size=Number(data.size),turn=Number(data.turn),board=data.board,inputKey=position(size,turn,board);
        const result=inputKey&&normalizedResult(data.result,size,board,turn),depth=data.requestedDepth,budget=data.budget;
        if(!result||!Number.isInteger(depth)||depth<1||depth>size*height(size)||!Number.isInteger(budget)||budget<0||budget>3600000)return json({error:'Invalid result'},400);
        if(!shortMateClaim(board,size,turn,result))return json({error:'Unconfirmed short mate'},400);
        if(!await certifiedResult(env.DB,size,turn,board,result))return json({error:'Unverified certainty'},400);
        // A proof with unknown distance can be shared only when its child is
        // independently present in the verified proof table.
        for(const move of result.moveScores){
          const claim=data.result.moveScores?.find(item=>item.column===move.column);
          if(!claim?.proven||Math.abs(claim.score)!==99889||move.proven)continue;
          const rows=height(size),cells=board.split('');let row=0;
          while(row<rows&&cells[move.column*rows+row]!=='0')row++;
          if(row>=rows)continue;
          cells[move.column*rows+row]=String(turn);
          if(await verifiedOutcome(env.DB,size,3-turn,cells.join(''))===-Math.sign(claim.score)){
            move.score=claim.score;move.proven=true;move.depth=0;
          }
        }
        const provenChildren=[];
        for(const move of result.moveScores){
          const claim=data.result.moveScores?.find(item=>item.column===move.column);
          if(!claim?.proven||!Number.isInteger(claim.score)||claim.score>=-99888)continue;
          const rows=height(size),cells=board.split('');let row=0;
          while(row<rows&&cells[move.column*rows+row]!=='0')row++;
          if(row>=rows)continue;
          cells[move.column*rows+row]=String(turn);
          const child=cells.join(''),opponent=3-turn;
          let reply=null;
          if(claim.score===-99998){
            reply=Array.from({length:size},(_,c)=>c).find(c=>shortMateClaim(child,size,opponent,{score:99999,best:c}));
          }else if(claim.certificate==='opponent-forcing-threat'&&Number.isInteger(claim.reply)&&claim.reply>=0&&claim.reply<size){
            const distance=100000+claim.score-1;
            if(distance>=3&&distance<=15){
              const unpacked=Array(100).fill(0);
              for(let c=0;c<size;c++)for(let r=0;r<rows;r++)unpacked[c*10+r]=Number(child[c*rows+r]);
              if(gravityForcingClaim(unpacked,opponent,size,100000-distance,claim.reply))reply=claim.reply;
            }
          }
          if(reply==null)continue;
          move.score=claim.score;move.proven=true;
          if(claim.certificate==='opponent-forcing-threat'){move.certificate=claim.certificate;move.reply=reply;}
          const canonicalChild=mirrorBoard(child,size),reversedChild=canonicalChild<child;
          provenChildren.push({board:reversedChild?canonicalChild:child,best:reversedChild?size-1-reply:reply});
        }
        for(const child of provenChildren){
          const packed=child.board;
          await env.DB.prepare(`INSERT INTO proven_positions
            (position_key, size, turn, board, pieces, outcome, best, verified, updated_at)
            VALUES (?, ?, ?, ?, ?, 1, ?, 1, CURRENT_TIMESTAMP)
            ON CONFLICT(position_key) DO UPDATE SET
            outcome=CASE WHEN proven_positions.verified=0 THEN 1 ELSE proven_positions.outcome END,
            best=CASE WHEN proven_positions.verified=0 THEN excluded.best ELSE proven_positions.best END,
            verified=1`)
            .bind(position(size,3-turn,packed),size,3-turn,packed,packed.replaceAll('0','').length,child.best).run();
        }
        const canonical=mirrorBoard(board,size),reversed=canonical<board,key=position(size,turn,reversed?canonical:board);
        const stored=reversed?mirrorResult(result,size):result;
        const existing=await env.DB.prepare('SELECT result FROM analysis_cache WHERE position_key = ?').bind(key).first();
        if(existing){try{if(!shortMateClaim(reversed?canonical:board,size,turn,JSON.parse(existing.result))){
          await env.DB.prepare('DELETE FROM analysis_cache WHERE position_key = ?').bind(key).run();
          await env.DB.prepare('DELETE FROM analysis_checkpoints WHERE position_key = ?').bind(key).run();
        }}catch{/* A malformed old record is ignored. */}}
        const checkpoint=!result.proven&&!result.forcedMove&&data.result.checkpoint
          ?normalizedCheckpoint(data.result.checkpoint,size,turn,result):null;
        if(data.result.checkpoint&&!checkpoint)return json({error:'Invalid checkpoint'},400);
        const rank=Number(result.proven||result.forcedMove)*100000000+result.depth*100000+Math.min(budget,3600000);
        await env.DB.prepare(`INSERT INTO analysis_cache (position_key, result, requested_depth, budget, rank, updated_at)
          VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(position_key) DO UPDATE SET result=excluded.result, requested_depth=excluded.requested_depth,
          budget=excluded.budget, rank=excluded.rank, updated_at=CURRENT_TIMESTAMP
          WHERE excluded.rank>analysis_cache.rank OR json_extract(analysis_cache.result, '$.reason')=7`)
          .bind(key,JSON.stringify(stored),depth,budget,rank).run();
        const written=new Set(),symmetricBoard=canonical===mirrorBoard(canonical,size);
        for(const move of mergeMoveScores(size,reversed?canonical:board,stored.moveScores)){
          if(!Number.isFinite(move.score))continue;
          const column=symmetricBoard?Math.min(move.column,size-1-move.column):move.column;
          if(written.has(column))continue;written.add(column);
          await env.DB.prepare(`INSERT INTO move_evaluations (position_key, column, result, depth, proven, updated_at)
            VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(position_key, column) DO UPDATE SET result=excluded.result, depth=excluded.depth,
            proven=excluded.proven, updated_at=CURRENT_TIMESTAMP
            WHERE excluded.proven>move_evaluations.proven OR
            (excluded.proven=move_evaluations.proven AND excluded.depth>=move_evaluations.depth)`)
            .bind(key,column,JSON.stringify({...move,column}),move.depth,Number(!!move.proven)).run();
        }
        if(checkpoint){
          await env.DB.prepare(`INSERT INTO analysis_checkpoints (position_key, depth, result, updated_at)
            VALUES (?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(position_key) DO UPDATE SET depth=excluded.depth, result=excluded.result, updated_at=CURRENT_TIMESTAMP
            WHERE excluded.depth>analysis_checkpoints.depth OR (excluded.depth=analysis_checkpoints.depth AND
            json_extract(excluded.result, '$.checkpoint.work')>
              COALESCE(json_extract(analysis_checkpoints.result, '$.checkpoint.work'),json_extract(analysis_checkpoints.result, '$.nodes'),0))`)
            .bind(key,result.depth,JSON.stringify({...stored,checkpoint})).run();
        }
        return json({saved:true});
      }
      return new Response('Method not allowed',{status:405,headers:{allow:'GET, PUT'}});
    }
    if(request.method!=='GET'&&request.method!=='HEAD')return new Response('Method not allowed',{status:405});
    const html=pages[path==='/'?'/index.html':path];
    if(!html)return new Response('Not found',{status:404});
    return new Response(request.method==='HEAD'?null:html,{headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store'}});
  }
};

async function authorized(request, secret) {
  const value = request.headers.get('Authorization') || '';
  if (!secret || !value.startsWith('Bearer ') || value.length > 512) return false;
  const encoder = new TextEncoder();
  const digest = async text => new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
  const [supplied, expected] = await Promise.all([digest(value.slice(7)), digest(secret)]);
  return supplied.reduce((difference, byte, i) => difference | (byte ^ expected[i]), 0) === 0;
}

export default {
  async fetch(request, env) {
    if (!env.PAGES_ORIGIN) return application.fetch(request, env);

    const origin = request.headers.get('Origin');
    if (origin && origin !== env.PAGES_ORIGIN) return json({error:'Origin not allowed'}, 403);

    const path = new URL(request.url).pathname;
    if (!path.startsWith('/api/')) return json({error:'Not found'}, 404);

    const headers = {
      'Access-Control-Allow-Origin': env.PAGES_ORIGIN,
      'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Vary': 'Origin'
    };
    if (request.method === 'OPTIONS') return new Response(null, {status:204, headers});

    let response;
    if (!await authorized(request, env.SYNC_KEY)) {
      response = json({error:'Invalid sync key'}, 401);
    } else if (path === '/api/sync' && request.method === 'GET') {
      response = env.DB ? json({ready:true}) : json({error:'Database unavailable'}, 503);
    } else {
      try {
        response = await application.fetch(request, env);
      } catch {
        response = json({error:'Analysis storage unavailable'}, 503);
      }
    }
    for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
    return response;
  }
};
