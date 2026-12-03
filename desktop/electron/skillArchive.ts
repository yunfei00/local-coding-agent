import {readFile,writeFile,mkdir,mkdtemp,rm} from "node:fs/promises";
import {inflateRawSync} from "node:zlib";
import {tmpdir} from "node:os";
import path from "node:path";
const LIMIT=16*1024*1024;
export async function withSkillZip<T>(zip:Buffer,fn:(folder:string)=>Promise<T>):Promise<T>{
  if(zip.length>LIMIT||zip.length<22)throw new Error("Invalid ZIP size");
  let end=-1;
  for(let i=zip.length-22;i>=Math.max(0,zip.length-65557);i--)if(zip.readUInt32LE(i)===0x06054b50&&i+22+zip.readUInt16LE(i+20)===zip.length){end=i;break;}
  if(end<0||zip.readUInt16LE(end+4)||zip.readUInt16LE(end+6))throw new Error("Unsupported ZIP");
  const count=zip.readUInt16LE(end+10),size=zip.readUInt32LE(end+12),offset=zip.readUInt32LE(end+16);
  if(count>256||count!==zip.readUInt16LE(end+8)||offset+size!==end)throw new Error("Invalid ZIP directory");
  const root=await mkdtemp(path.join(tmpdir(),"lca-skill-zip-"));
  try{
    let cursor=offset,total=0;const seen=new Set<string>();const manifests:string[]=[];
    for(let i=0;i<count;i++){
      if(cursor+46>end||zip.readUInt32LE(cursor)!==0x02014b50)throw new Error("Invalid ZIP entry");
      const flags=zip.readUInt16LE(cursor+8),method=zip.readUInt16LE(cursor+10),compressed=zip.readUInt32LE(cursor+20),length=zip.readUInt32LE(cursor+24),n=zip.readUInt16LE(cursor+28),extra=zip.readUInt16LE(cursor+30),comment=zip.readUInt16LE(cursor+32),attrs=zip.readUInt32LE(cursor+38),local=zip.readUInt32LE(cursor+42);
      if(cursor+46+n+extra+comment>end||flags&1||![0,8].includes(method)||((attrs>>>16)&0xf000)===0xa000)throw new Error("Unsupported ZIP entry");
      const name=zip.subarray(cursor+46,cursor+46+n).toString("utf8");cursor+=46+n+extra+comment;
      const dir=name.endsWith("/"),parts=name.replace(/\/$/,"").split("/");
      if(parts.some(p=>!p||p==="."||p===".."||/[\\:\x00-\x1f<>|?*"]/.test(p)||/[. ]$/.test(p)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)))throw new Error("Unsafe ZIP path");
      const key=parts.join("/").toLowerCase();if(seen.has(key))throw new Error("Duplicate ZIP path");seen.add(key);
      if(local+30>offset||zip.readUInt32LE(local)!==0x04034b50)throw new Error("Invalid local ZIP entry");
      const start=local+30+zip.readUInt16LE(local+26)+zip.readUInt16LE(local+28);
      if(start+compressed>offset||total+length>LIMIT)throw new Error("ZIP exceeds limits");
      total+=length;
      const target=path.join(root,...parts);
      if(dir){await mkdir(target,{recursive:true});continue;}
      const raw=zip.subarray(start,start+compressed);
      const data=method===0?raw:inflateRawSync(raw,{maxOutputLength:Math.max(1,length)});
      if(data.length!==length)throw new Error("ZIP size mismatch");
      await mkdir(path.dirname(target),{recursive:true});await writeFile(target,data,{flag:"wx"});
      if(parts.at(-1)==="SKILL.md")manifests.push(path.dirname(target));
    }
    if(cursor!==end||manifests.length!==1)throw new Error("ZIP must contain exactly one SKILL.md");
    return await fn(manifests[0]);
  }finally{await rm(root,{recursive:true,force:true});}
}
export async function installSkillZip<T>(file:string,fn:(folder:string)=>Promise<T>){return withSkillZip(await readFile(file),fn);}
export async function installGitHubSkill<T>(repository:string,revision:string,fn:(folder:string)=>Promise<T>,request:typeof fetch=fetch){
  if(!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)||repository.split("/").some(p=>p==="."||p==="..")||! /^[a-f0-9]{40}$/i.test(revision))throw new Error("Use owner/repository and a full commit SHA");
  const response=await request("https://codeload.github.com/"+repository+"/zip/"+revision,{redirect:"error",signal:AbortSignal.timeout(60000)});
  if(!response.ok||!response.body)throw new Error("GitHub download failed");
  const reader=response.body.getReader();const chunks:Buffer[]=[];let size=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>LIMIT)throw new Error("GitHub archive too large");chunks.push(Buffer.from(value));}}finally{await reader.cancel().catch(()=>{});}
  return withSkillZip(Buffer.concat(chunks),fn);
}
