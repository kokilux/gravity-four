/* Shared board geometry. The engine ABI always uses a padded 10x10
 * buffer: index = column * 10 + row, with row zero at the bottom. Unused
 * cells are zero. A size of 7 means seven columns and six rows. */
const GRAVITY_BOARD_SIZES=Object.freeze([7,9]);
const gravityHeight=size=>size===7?6:9;
const gravityCapacity=size=>size*gravityHeight(size);
const gravityDimensions=size=>gravityHeight(size)+'×'+size;
const GRAVITY_GEOMETRIES=new Map();
function gravityGeometry(size=9) {
  if(!GRAVITY_BOARD_SIZES.includes(size))throw new RangeError('Supported board sizes: 6×7, 9×9');
  if(GRAVITY_GEOMETRIES.has(size))return GRAVITY_GEOMETRIES.get(size);
  const rows=gravityHeight(size);
  const directions=[[1,0],[0,1],[1,1],[1,-1]],windows=[];
  const center=(size-1)/2;
  const order=Array.from({length:size},(_,c)=>c).sort((a,b)=>Math.abs(a-center)-Math.abs(b-center)||a-b);
  for(let c=0;c<size;c++)for(let r=0;r<rows;r++)for(const [dc,dr] of directions) {
    const x=c+3*dc,y=r+3*dr;
    if(x>=0&&x<size&&y>=0&&y<rows)windows.push([0,1,2,3].map(k=>(c+k*dc)*10+r+k*dr));
  }
  const geometry={size,rows,capacity:size*rows,center,order,directions,windows};
  GRAVITY_GEOMETRIES.set(size,geometry);return geometry;
}
function gravityOpeningColumns(size,budget) {
  const center=(size-1)/2,radius=budget<1200?1.5:2.5;
  return Array.from({length:size},(_,c)=>c).filter(c=>Math.abs(c-center)<=radius);
}
function gravityOpeningFirst(size) {
  return size%2?Math.floor(size/2):size/2-(Math.random()<.5?1:0);
}
function validateGravityInput(board,turn,size=9) {
  gravityGeometry(size);
  if(board.length!==100||!(turn===1||turn===2))throw new Error('Invalid engine input');
  for(let c=0;c<10;c++) {
    let empty=false;
    for(let r=0;r<10;r++) {
      const value=board[c*10+r];
      if(!Number.isInteger(value)||value<0||value>2)throw new Error('Invalid cell value');
      if(c>=size||r>=gravityHeight(size)){if(value)throw new Error('Piece outside the selected board');continue;}
      if(value&&empty)throw new Error('Invalid gravity position');
      if(!value)empty=true;
    }
  }
}
/* Independently check near-mate claims against every legal reply. A score of
 * 100000-n claims a forced win/loss within n plies, not just a good line. */
function gravityShortMateClaim(board,turn,size,score,best) {
  if(Math.abs(score)<=99888)return true;
  const distance=100000-Math.abs(score);
  if(!Number.isInteger(distance)||distance<1)return false;
  if(distance>5)return true;
  const rows=gravityHeight(size),b=Array.from(board),heights=Array.from({length:size},(_,c)=>{
    let r=0;while(r<rows&&b[c*10+r])r++;return r;
  });
  function four(c,r,s){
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
    const value=four(c,r,s)?1:left>1?-solve(3-s,left-1):0;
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
  if(score>0)return Number.isInteger(best)&&best>=0&&best<size&&heights[best]<rows&&play(best,turn,distance)===1;
  return solve(turn,distance)===-1;
}
/* Independently verify a forcing-threat certificate. Every defender reply
 * is tested; moves without an immediate threat are never accepted as proof. */
function gravityForcingClaim(board,turn,size,score,best) {
  const distance=100000-score,rows=gravityHeight(size);
  if(!Number.isInteger(distance)||distance<3||distance>15||!Number.isInteger(best)||best<0||best>=size)return false;
  const b=Array.from(board),heights=Array.from({length:size},(_,c)=>{let r=0;while(r<rows&&b[c*10+r])r++;return r;});
  const directions=[[1,0],[0,1],[1,1],[1,-1]];
  function four(c,r,s){for(const [dc,dr] of directions){let count=1;
    for(const sign of [-1,1])for(let k=1;k<4;k++){const x=c+sign*k*dc,y=r+sign*k*dr;
      if(x<0||x>=size||y<0||y>=rows||b[x*10+y]!==s)break;count++;}
    if(count>=4)return true;
  }return false;}
  for(const window of gravityGeometry(size).windows){const first=b[window[0]];if(first&&window.every(i=>b[i]===first))return false;}
  const winning=s=>Array.from({length:size},(_,c)=>c).filter(c=>heights[c]<rows&&four(c,heights[c],s));
  const memo=new Map();let visited=0;
  function prove(s,left,rootMove){
    if(++visited>250000)return false;
    const immediate=winning(s);if(immediate.length)return rootMove==null||immediate.includes(rootMove);
    if(left<3)return false;
    let key;if(rootMove==null){key=left+':'+s+':'+Array.from({length:size},(_,c)=>b.slice(c*10,c*10+heights[c]).join('')).join('|');
      if(memo.has(key))return memo.get(key);}
    for(const c of rootMove==null?Array.from({length:size},(_,i)=>i):[rootMove])if(heights[c]<rows){
      const r=heights[c]++,at=c*10+r;b[at]=s;
      let holds=winning(s).length>0;
      if(holds)for(let d=0;d<size;d++)if(heights[d]<rows){const dr=heights[d]++,di=d*10+dr;b[di]=3-s;
        const reply=!four(d,dr,3-s)&&prove(s,left-2,null);b[di]=0;heights[d]--;
        if(!reply){holds=false;break;}}
      b[at]=0;heights[c]--;
      if(holds){if(key)memo.set(key,true);return true;}
    }
    if(key)memo.set(key,false);return false;
  }
  return prove(turn,distance,best);
}
