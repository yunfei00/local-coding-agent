import {mkdir,lstat,readdir,readFile,writeFile,rename,rm,realpath,mkdtemp} from "node:fs/promises";
import path from "node:path";

const validName=/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const MAX_BYTES=16*1024*1024;
const MAX_FILES=256;
function validateManifest(name:string,manifest:string) {
  if(Buffer.byteLength(manifest)>256*1024)throw new Error("SKILL.md 不能超过 256 KiB");
  const header=manifest.replace(/^\uFEFF/,"").replace(/\r\n/g,"\n").match(/^---\n([\s\S]*?)\n---(?:\n|$)/)?.[1];
  if(!header||header.split("\n").filter(line=>/^name\s*:/.test(line)).length!==1||
     !header.split("\n").some(line=>line.trim()==="name: "+name)||
     !/^description:\s*\S[^\r\n]*$/m.test(header))throw new Error("SKILL.md 需要匹配的 name 和 description");
}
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
async function copySkillFiles(source:string,target:string,check?:(data:Buffer)=>void){
  let bytes=0,count=0;
  async function copy(from:string,to:string){
    for(const entry of await readdir(from,{withFileTypes:true})){
      if(++count>MAX_FILES)throw new Error("Skill package too large");
      if(/[<>:"|?*\\]/.test(entry.name)||/[. ]$/.test(entry.name)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(entry.name))throw new Error("Unsafe file name");
      if(entry.name.startsWith(".") || (from!==source && entry.name.toLowerCase()==="skill.md"))throw new Error("Hidden files and nested skill manifests forbidden");
      const input=path.join(from,entry.name),output=path.join(to,entry.name);
      const st=await lstat(input);
      if(st.isSymbolicLink()||await realpath(input)!==input)throw new Error("Skill links forbidden");
      if(st.isDirectory()){await mkdir(output);await copy(input,output);}
      else if(st.isFile()){
        if(bytes+st.size>MAX_BYTES)throw new Error("Skill package too large");
        const data=await readFile(input);bytes+=data.length;
        if(bytes>MAX_BYTES)throw new Error("Skill package too large");
        check?.(data);
        await writeFile(output,data,{flag:"wx"});
      }else throw new Error("Unsupported skill file");
    }
  }
  await copy(source,target);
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
  private async locate(name:string){
    validateSkillName(name);
    const roots=await this.roots();
    const enabled=path.join(roots.enabled,name);
    const active=!await absent(enabled);
    const folder=active?enabled:path.join(roots.disabled,name);
    if(await directory(folder)!==folder)throw new Error("技能目录不可用");
    return {roots,folder,active};
  }
  readManifest(name:string){return this.serialize(async()=>{
    const {folder,active}=await this.locate(name);
    const manifest=path.join(folder,"SKILL.md"),info=await lstat(manifest);
    if(!info.isFile()||info.isSymbolicLink()||info.size>256*1024||await realpath(manifest)!==manifest)
      throw new Error("技能说明文件不可用");
    const workflowFile=path.join(folder,"workflow.json");
    let workflow:string|undefined;
    if(!await absent(workflowFile)){
      const workflowInfo=await lstat(workflowFile);
      if(!workflowInfo.isFile()||workflowInfo.isSymbolicLink()||workflowInfo.size>64*1024||await realpath(workflowFile)!==workflowFile)
        throw new Error("技能工作流文件不可用");
      workflow=await readFile(workflowFile,"utf8");
    }
    const parameterFile=path.join(folder,"parameters.json");
    let parameters:string|undefined;
    if(!await absent(parameterFile)){
      const parameterInfo=await lstat(parameterFile);
      if(!parameterInfo.isFile()||parameterInfo.isSymbolicLink()||parameterInfo.size>64*1024||await realpath(parameterFile)!==parameterFile)
        throw new Error("技能参数定义文件不可用");
      parameters=await readFile(parameterFile,"utf8");
    }
    return {manifest:await readFile(manifest,"utf8"),folder,enabled:active,workflow,parameters};
  });}
  duplicate(name:string,newName:string){return this.serialize(async()=>{
    validateSkillName(newName);
    const {roots,folder}=await this.locate(name);
    const target=path.join(roots.disabled,newName);
    if(!await absent(target)||!await absent(path.join(roots.enabled,newName)))throw new Error("技能名称已存在");
    const stage=await mkdtemp(path.join(roots.root,".copy-"));
    try{
      await copySkillFiles(folder,stage);
      const manifestFile=path.join(stage,"SKILL.md");
      const manifest=await readFile(manifestFile,"utf8");
      validateManifest(name,manifest);
      const duplicate=manifest.replace(/^name\s*:.*$/m,"name: "+newName);
      validateManifest(newName,duplicate);
      await writeFile(manifestFile,duplicate,"utf8");
      await rename(stage,target);
    }finally{await rm(stage,{recursive:true,force:true});}
  });}

  exportDirectory(name:string,parent:string,check:(data:Buffer)=>void){return this.serialize(async()=>{
    const {roots,folder}=await this.locate(name);
    const output=await directory(parent);
    const relative=path.relative(roots.root,output);
    if(!relative||(!relative.startsWith(".."+path.sep)&&relative!==".."&&!path.isAbsolute(relative)))throw new Error("请选择技能库以外的导出目录");
    const target=path.join(output,name);
    if(!await absent(target))throw new Error("导出目录已包含同名文件或文件夹");
    const stage=await mkdtemp(path.join(output,".lca-skill-"));
    try{
      await copySkillFiles(folder,stage,check);
      validateManifest(name,await readFile(path.join(stage,"SKILL.md"),"utf8"));
      if(!await absent(target))throw new Error("导出目录已包含同名文件或文件夹");
      await rename(stage,target);
      return target;
    }finally{await rm(stage,{recursive:true,force:true});}
  });}
  saveManifest(name:string,manifest:string,edit:boolean,workflow?:string,parameters?:string){return this.serialize(async()=>{
    validateSkillName(name);validateManifest(name,manifest);
    const roots=await this.roots();
    const target=path.join(roots.disabled,name);
    if(!await absent(path.join(roots.enabled,name)))throw new Error("请先禁用技能再编辑");
    const stage=await mkdtemp(path.join(roots.root,".editor-"));
    try{
      if(edit){
        const candidate=new SkillLibrary(stage);
        await candidate.install(name,target);
        const folder=path.join(stage,"disabled",name);
        await writeFile(path.join(folder,"SKILL.md"),manifest,"utf8");
        if(workflow)await writeFile(path.join(folder,"workflow.json"),workflow,"utf8");
        if(parameters)await writeFile(path.join(folder,"parameters.json"),parameters,"utf8");
        await this.replaceDisabled(roots,target,folder,name);
      }else{
        if(!await absent(target))throw new Error("技能名称已存在");
        const folder=path.join(stage,name);
        await mkdir(folder);
        await writeFile(path.join(folder,"SKILL.md"),manifest,{encoding:"utf8",flag:"wx"});
        if(workflow)await writeFile(path.join(folder,"workflow.json"),workflow,{encoding:"utf8",flag:"wx"});
        if(parameters)await writeFile(path.join(folder,"parameters.json"),parameters,{encoding:"utf8",flag:"wx"});
        await rename(folder,target);
      }
    }finally{await rm(stage,{recursive:true,force:true});}
  });}
  private async replaceDisabled(roots:Awaited<ReturnType<SkillLibrary["roots"]>>,target:string,folder:string,name:string){
    const backup=path.join(roots.root,"backups"),previous=path.join(backup,name);
    await mkdir(backup,{recursive:true});
    if(await directory(backup)!==backup)throw new Error("技能备份目录不可用");
    if(!await absent(previous))throw new Error("请先回滚或清理原备份，再保存下一版");
    await rename(target,previous);
    try{await rename(folder,target);}
    catch(error){await rename(previous,target);throw error;}
  }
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
    try{
      await copySkillFiles(src,staging);
      const manifest=await readFile(path.join(staging,"SKILL.md"),"utf8");
      validateManifest(name,manifest);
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
      const stage=await mkdtemp(path.join(roots.root,".update-"));
      try{
        const candidate=new SkillLibrary(stage);
        await candidate.install(name,source);
        await this.replaceDisabled(roots,target,path.join(stage,"disabled",name),name);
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
