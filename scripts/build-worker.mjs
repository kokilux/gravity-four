import {readFile,mkdir,writeFile,cp,rm} from 'node:fs/promises';
const root=new URL('../',import.meta.url),dist=new URL('../dist/',import.meta.url);
const source=await readFile(new URL('worker/index.js',root),'utf8');
const geometry=await readFile(new URL('src/geometry.js',root),'utf8');
if(process.argv[2]==='--api-only'){
  if(!process.argv[3])throw Error('Pass the output path for the standalone Worker.');
  await writeFile(process.argv[3],geometry+'\n'+source.replace('__PAGES__','{}'));
  process.exit(0);
}
const names=['index.html','analysis.html','fast-move.html','fast-move-demo.html'];
const pages={};for(const name of names)pages['/'+name]=await readFile(new URL(name,root),'utf8');
await rm(dist,{recursive:true,force:true});
await mkdir(new URL('server/',dist),{recursive:true});
await mkdir(new URL('.openai/',dist),{recursive:true});
await writeFile(new URL('server/index.js',dist),geometry+'\n'+source.replace('__PAGES__',JSON.stringify(pages)));
await cp(new URL('.openai/hosting.json',root),new URL('.openai/hosting.json',dist));
await cp(new URL('drizzle/',root),new URL('.openai/drizzle/',dist),{recursive:true});
console.log('Worker artifact built with '+names.length+' pages');
