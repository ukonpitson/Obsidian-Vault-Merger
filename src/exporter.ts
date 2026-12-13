import {promises as fs} from 'node:fs';
import path from 'node:path';
import {scanVault} from './scanner';
import {stripContent} from './markdown';
import {writeZipFromFiles} from './zip';

export interface ExportOptions{vault:string;destination:string;zipName:string;sanitized:boolean;dryRun:boolean;}
function ruleFor(rel:string):'keep-headings'|'keep-frontmatter'|'keep-structure'|undefined{return undefined;}
export async function exportVault(o:ExportOptions){const files=await scanVault(o.vault);const entries=[];let sanitized=0;for(const f of files){if(f.path.startsWith('.ovm/'))continue;const rule=ruleFor(f.path);if(o.sanitized&&f.markdown&&rule){const content=await fs.readFile(path.join(o.vault,f.path),'utf8');entries.push({source:f.path,entry:f.path,content:Buffer.from(stripContent(content,rule),'utf8')});sanitized++;}else entries.push({source:f.path,entry:f.path});}const out=path.join(o.destination,o.zipName.endsWith('.zip')?o.zipName:o.zipName+'.zip');if(!o.dryRun){await fs.mkdir(o.destination,{recursive:true});await writeZipFromFiles(o.vault,entries,out);}return {total:files.length,sanitized,output:out,dryRun:o.dryRun};}
