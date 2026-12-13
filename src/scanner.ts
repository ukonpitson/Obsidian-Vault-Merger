import {createHash} from 'node:crypto';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {FileInfo} from './types';
import {headings,links,normalizeMarkdown} from './markdown';

async function walk(dir:string, root:string, out:FileInfo[]):Promise<void>{ for(const e of await fs.readdir(dir,{withFileTypes:true})){ if(e.name==='.ovm'||e.name==='.ovmignore'||e.name==='.trash') continue; const p=path.join(dir,e.name); if(e.isDirectory()) await walk(p,root,out); else { const buf=await fs.readFile(p); const rel=path.relative(root,p).split(path.sep).join('/'); const sha=createHash('sha256').update(buf).digest('hex'); const st=await fs.stat(p); const md=/\.md$/i.test(e.name); let h:string[]=[],w:string[]=[],ml:string[]=[],nh:string|undefined; if(md){const s=buf.toString('utf8');h=headings(s);const l=links(s);w=l.wikilinks;ml=l.markdownLinks;nh=createHash('sha256').update(normalizeMarkdown(s)).digest('hex');} out.push({path:rel,size:st.size,mtimeMs:st.mtimeMs,sha256:sha,normalizedSha256:nh,markdown:md,headings:h,wikilinks:w,markdownLinks:ml}); }} }
export async function scanVault(root:string):Promise<FileInfo[]>{const out:FileInfo[]=[];await walk(root,root,out);return out.sort((a,b)=>a.path.localeCompare(b.path));}
export async function hashFile(root:string,rel:string):Promise<string>{const b=await fs.readFile(path.join(root,rel));return createHash('sha256').update(b).digest('hex');}
