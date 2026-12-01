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
    const result:{name:string;enabled:boolean;recoveryRequired?:boolean}[]=[];
    for(const enabled of [true,false]){
      for(const entry of await readdir(enabled?roots.enabled:roots.disabled,{withFileTypes:true})){
        if(entry.isDirectory()&&!entry.isSymbolicLink()&&validName.test(entry.name))
          result.push({name:entry.name,enabled});
      }
    }
    const backup=path.join(roots.root,"backups");
    if(!await absent(backup)){
      if(await directory(backup)!==backup)throw new Error("Unsafe backup directory");
      for(const entry of await readdir(backup,{withFileTypes:true})){
        if(entry.isDirectory()&&!entry.isSymbolicLink()&&validName.test(entry.name)&&!result.some(s=>s.name===entry.name))
          result.push({name:entry.name,enabled:false,recoveryRequired:true});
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
    const reverse=path.relative(src,roots.root);
    if(!reverse||(!reverse.startsWith(".."+path.sep)&&reverse!==".."&&!path.isAbsolute(reverse)))throw new Error("Cannot install a parent of managed library");
    const target=path.join(roots.disabled,name);
    if(!await absent(target)||!await absent(path.join(roots.enabled,name)))throw new Error("Skill already exists");
    const staging=await mkdtemp(path.join(roots.root,".install-"));
    let bytes=0,count=0;
    async function copy(from:string,to:string){
      for(const entry of await readdir(from,{withFileTypes:true})){
        if(++count>MAX_FILES)throw new Error("Skill package too large");
        if(/[<>:"|?*\\]/.test(entry.name)||/[. ]$/.test(entry.name)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(entry.name))throw new Error("Unsafe file name");
        if(entry.name.startsWith(".") || (from!==src && entry.name.toLowerCase()==="skill.md"))throw new Error("Hidden files and nested skill manifests forbidden");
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
    if(await directory(source)!==source)throw new Error("Unsafe skill directory");
    await rename(source,target);
  });}
  audit(name:string){return this.serialize(async()=>{
    validateSkillName(name);
    const roots=await this.roots();
    const enabled=path.join(roots.enabled,name);
    const target=await directory(await absent(enabled)?path.join(roots.disabled,name):enabled);
    const issues:{file:string;risk:string}[]=[];
    let files=0,bytes=0;
    async function scan(folder:string){
      for(const entry of await readdir(folder,{withFileTypes:true})){
        const file=path.join(folder,entry.name),rel=path.relative(target,file);
        const st=await lstat(file);
        if(++files>MAX_FILES)throw new Error("Skill package too large");
        if(st.isSymbolicLink()){issues.push({file:rel,risk:"链接文件"});continue;}
        if(st.isDirectory()){if(await directory(file)!==file)throw new Error("Unsafe directory");await scan(file);continue;}
        if(!st.isFile()){issues.push({file:rel,risk:"特殊文件"});continue;}
        bytes+=st.size;if(bytes>MAX_BYTES)throw new Error("Skill package too large");
        if(/\.(py|sh|ps1|bat|cmd|js|ts|exe|dll|msi)$/i.test(file))issues.push({file:rel,risk:"可执行内容"});
        if(/\.(md|txt|json|yaml|yml|py|sh|ps1|bat|cmd|js|ts)$/i.test(file)){
          const content=await readFile(file,"utf8");
          if(/(?:curl|wget|Invoke-WebRequest).{0,160}(?:\||iex|bash)/i.test(content))issues.push({file:rel,risk:"远程命令执行"});
          if(/rm\s+-rf|Remove-Item.{0,100}-Recurse|\.ssh|\.env\b|id_rsa/i.test(content))issues.push({file:rel,risk:"敏感文件或破坏性命令"});
        }
      }
    }
    await scan(target);
    return {files,issues};
  });}
  async update(name:string,source:string){
    validateSkillName(name);
    return this.serialize(async()=>{
      const roots=await this.roots();
      const target=path.join(roots.disabled,name);
      if(!await absent(path.join(roots.enabled,name)))throw new Error("Disable skill before updating");
      await directory(target);
      const backup=path.join(roots.root,"backups");
      await mkdir(backup,{recursive:true});
      if(await directory(backup)!==backup)throw new Error("Unsafe backup directory");
      const previous=path.join(backup,name);
      if(!await absent(previous))throw new Error("Rollback or discard existing backup before updating");
      const stage=await mkdtemp(path.join(roots.root,".update-"));
      try{
        const candidate=new SkillLibrary(stage);
        await candidate.install(name,source);
        await rename(target,previous);
        try{await rename(path.join(stage,"disabled",name),target);}
        catch(error){await rename(previous,target);throw error;}
      }finally{await rm(stage,{recursive:true,force:true});}
    });
  }
  discardBackup(name:string){return this.serialize(async()=>{
    validateSkillName(name);
    const roots=await this.roots();
    const backup=path.join(roots.root,"backups");
    if(await absent(backup))return;
    if(await directory(backup)!==backup)throw new Error("Unsafe backup directory");
    const previous=path.join(backup,name);
    if(await absent(previous))return;
    if(await directory(previous)!==previous)throw new Error("Unsafe backup");
    await directory(path.join(roots.disabled,name));
    await rm(previous,{recursive:true});
  });}
  rollback(name:string){return this.serialize(async()=>{
    validateSkillName(name);
    const roots=await this.roots();
    if(!await absent(path.join(roots.enabled,name)))throw new Error("Disable skill before rollback");
    const backup=path.join(roots.root,"backups");
    if(await directory(backup)!==backup)throw new Error("Unsafe backup directory");
    const previous=path.join(backup,name),target=path.join(roots.disabled,name);
    await directory(previous);
    if(await absent(target)){await rename(previous,target);return;}
    await directory(target);
    const stage=await mkdtemp(path.join(roots.root,".rollback-"));
    const displaced=path.join(stage,name);
    await rename(target,displaced);
    try{await rename(previous,target);}
    catch(error){await rename(displaced,target);throw error;}
    await rm(stage,{recursive:true,force:true});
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
