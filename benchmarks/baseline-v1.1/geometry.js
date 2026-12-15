/* Shared square-board geometry. The engine ABI always uses a padded 10x10
 * buffer: index = column * 10 + row, with row zero at the bottom. Unused
 * cells are zero. UI dimensions and search limits are the selected size. */
const GRAVITY_BOARD_SIZES=Object.freeze([7,9,10]);
const GRAVITY_GEOMETRIES=new Map();
function gravityGeometry(size=10) {
  if(!GRAVITY_BOARD_SIZES.includes(size))throw new RangeError('Supported board sizes: 7, 9, 10');
  if(GRAVITY_GEOMETRIES.has(size))return GRAVITY_GEOMETRIES.get(size);
  const directions=[[1,0],[0,1],[1,1],[1,-1]],windows=[];
  const center=(size-1)/2;
  const order=Array.from({length:size},(_,c)=>c).sort((a,b)=>Math.abs(a-center)-Math.abs(b-center)||a-b);
  for(let c=0;c<size;c++)for(let r=0;r<size;r++)for(const [dc,dr] of directions) {
    const x=c+3*dc,y=r+3*dr;
    if(x>=0&&x<size&&y>=0&&y<size)windows.push([0,1,2,3].map(k=>(c+k*dc)*10+r+k*dr));
  }
  const geometry={size,capacity:size*size,center,order,directions,windows};
  GRAVITY_GEOMETRIES.set(size,geometry);return geometry;
}
function gravityOpeningColumns(size,budget) {
  const center=(size-1)/2,radius=budget<1200?1.5:2.5;
  return Array.from({length:size},(_,c)=>c).filter(c=>Math.abs(c-center)<=radius);
}
function gravityOpeningFirst(size) {
  return size%2?Math.floor(size/2):size/2-(Math.random()<.5?1:0);
}
function validateGravityInput(board,turn,size=10) {
  gravityGeometry(size);
  if(board.length!==100||!(turn===1||turn===2))throw new Error('Invalid engine input');
  for(let c=0;c<10;c++) {
    let empty=false;
    for(let r=0;r<10;r++) {
      const value=board[c*10+r];
      if(!Number.isInteger(value)||value<0||value>2)throw new Error('Invalid cell value');
      if(c>=size||r>=size){if(value)throw new Error('Piece outside the selected board');continue;}
      if(value&&empty)throw new Error('Invalid gravity position');
      if(!value)empty=true;
    }
  }
}
