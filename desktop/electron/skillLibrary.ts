import {mkdir,lstat,readdir,readFile,writeFile,rename,rm,realpath,mkdtemp} from "node:fs/promises";
import path from "node:path";

const validName=/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const MAX_BYTES=16*1024*1024;
const MAX_FILES=256;
export function validateSkillName(name:string){
  if(name.length>64||!validName.test(name)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name))throw new Error("Invalid skill name");
  return name;
}
async function directory(p:string){
  const st=await lstat(p);
  if(!st.isDirectory()||st.isSymbolicLink())throw new Error("Unsafe skill directory");
  return realpath(p);
}
async function absent(p:string){
  try{await lstat(p);return false;}catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return true;throw e;}
}
export class SkillLibrary {
  private tail:Promise<unknown>=Promise.resolve();
  constructor(private readonly root:string){}
  private serialize<T>(fn:()=>Promise<T>):Promise<T>{
    const result=this.tail.then(fn);
    this.tail=result.catch(()=>{});
    return result;
  }
  private async roots(){
    await mkdir(this.root,{recursive:true});
    const root=await directory(this.root);
    const enabled=path.join(root,"enabled"),disabled=path.join(root,"disabled");
    for(const p of [enabled,disabled]){
      await mkdir(p,{recursive:true});
      if(await directory(p)!==p)throw new Error("Unsafe managed skill root");
    }
    return {root,enabled,disabled};
  }
  async nativeDirectory(){return (await this.roots()).enabled;}
  list(){return this.serialize(async()=>{
    const roots=await this.roots();
    const result:{name:string;enabled:boolean}[]=[];
    for(const enabled of [true,false]){
      for(const entry of await readdir(enabled?roots.enabled:roots.disabled,{withFileTypes:true})){
        if(entry.isDirectory()&&!entry.isSymbolicLink()&&validName.test(entry.name))
          result.push({name:entry.name,enabled});
      }
    }
    return result.sort((a,b)=>a.name.localeCompare(b.name));
  });}
  install(name:string,source:string){return this.serialize(async()=>{
    validateSkillName(name);
    const roots=await this.roots();
    const src=await directory(source);
    const relative=path.relative(roots.root,src);
    if(!relative||(!relative.startsWith(".."+path.sep)&&relative!==".."&&!path.isAbsolute(relative)))throw new Error("Cannot install from managed library");
    const target=path.join(roots.disabled,name);
    if(!await absent(target)||!await absent(path.join(roots.enabled,name)))throw new Error("Skill already exists");
    const staging=await mkdtemp(path.join(roots.root,".install-"));
    let bytes=0,count=0;
    async function copy(from:string,to:string){
      for(const entry of await readdir(from,{withFileTypes:true})){
        if(++count>MAX_FILES)throw new Error("Skill package too large");
        if(/[<>:"|?*\\]/.test(entry.name)||/[. ]$/.test(entry.name)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(entry.name))throw new Error("Unsafe file name");
        const input=path.join(from,entry.name),output=path.join(to,entry.name);
        const st=await lstat(input);
        if(st.isSymbolicLink())throw new Error("Skill links forbidden");
        if(st.isDirectory()){if(await directory(input)!==input)throw new Error("Unsafe directory");await mkdir(output);await copy(input,output);}
        else if(st.isFile()){
          if(bytes+st.size>MAX_BYTES)throw new Error("Skill package too large");
          const data=await readFile(input);bytes+=data.length;
          if(bytes>MAX_BYTES)throw new Error("Skill package too large");
          await writeFile(output,data,{flag:"wx"});
        }else throw new Error("Unsupported skill file");
      }
    }
    try{
      await copy(src,staging);
      const manifest=await readFile(path.join(staging,"SKILL.md"),"utf8");
      const header=manifest.replace(/^\uFEFF/,"").replace(/\r\n/g,"\n").match(/^---\n([\s\S]*?)\n---(?:\n|$)/)?.[1];
      if(!header||header.split("\n").filter(line=>/^name\s*:/.test(line)).length!==1||
         !header.split("\n").some(line=>line.trim()==="name: "+name)||
         !/^description:\s*\S.+$/m.test(header))throw new Error("Invalid skill metadata");
      await rename(staging,target);
    }finally{await rm(staging,{recursive:true,force:true});}
  });}
  setEnabled(name:string,enabled:boolean){return this.serialize(async()=>{
    validateSkillName(name);
    const roots=await this.roots();
    const source=path.join(enabled?roots.disabled:roots.enabled,name);
    const target=path.join(enabled?roots.enabled:roots.disabled,name);
    if(!await absent(target)){if(await absent(source)){await directory(target);return;}throw new Error("Duplicate skill state");}
    await directory(source);
    await rename(source,target);
  });}
  uninstall(name:string){return this.serialize(async()=>{
    validateSkillName(name);
    const roots=await this.roots();
    const target=path.join(roots.disabled,name);
    if(!await absent(path.join(roots.enabled,name)))throw new Error("Disable skill before uninstalling");
    await directory(target);
    await rm(target,{recursive:true});
  });}
}
