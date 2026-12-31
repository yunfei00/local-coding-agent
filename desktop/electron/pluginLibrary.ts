import {lstat,readFile,writeFile,realpath,mkdir,readdir,rename,rm,mkdtemp,unlink} from "node:fs/promises";
import path from "node:path";
import {SkillLibrary,validateSkillName} from "./skillLibrary";

export type PluginInfo={name:string;title:string;description:string;version:string;skills:string[];enabled:boolean;installed:boolean;origin?:string};
const bundled=[
  {name:"release-check",title:"发布助手",description:"审阅版本变更、整理更新日志，核对发布前的验证证据。",skills:[
    ["release-notes","根据实际 Git 变更整理面向用户的中文版本说明，区分新功能、修复和限制。不发布、不推送。"],
    ["release-evidence","根据当前项目的构建记录和测试结果检查发布准备情况，列出缺失证据。未经核验的项目不能标记通过。"]]},
  {name:"meeting-kit",title:"会议助手",description:"从会议记录中提炼决策、待办和待确认的问题。",skills:[
    ["meeting-notes","根据用户提供的会议记录整理议题、决定与分歧。缺失信息标为未提及，不补造结论。"],
    ["meeting-actions","从会议记录提炼待办，按负责人、任务、截止时间制表。未分配的任务单列，不发送任何消息。"]]}
];

// Windows may hand us a short (8.3) path for a user-selected directory.
// Inspect the original chain before resolving it, then validate children strictly.
async function importRoot(folder:string){
  if(!path.isAbsolute(folder))throw new Error("请选择完整的插件目录路径");
  const selected=path.resolve(folder);
  for(let parent=selected;;parent=path.dirname(parent)){
    const info=await lstat(parent);
    if(info.isSymbolicLink()||!info.isDirectory())throw new Error("插件目录不能包含链接或非目录项");
    if(path.dirname(parent)===parent)break;
  }
  return checked(await realpath(selected));
}
async function checked(target:string,folder=true){
  const info=await lstat(target);
  if(info.isSymbolicLink()||path.relative(target,await realpath(target))||
    (folder?!info.isDirectory():!info.isFile()||info.size>65536))throw new Error("不支持链接、特殊文件或过大的插件清单");
  return target;
}
async function manifest(file:string){
  const value=JSON.parse(await readFile(await checked(file,false),"utf8"));
  if(typeof value?.name!=="string")throw new Error("缺少插件标识");
  const name=validateSkillName(value.name);
  const clean=(x:unknown,max:number)=>typeof x==="string"?x.trim().slice(0,max):"";
  return {name,title:clean(value.interface?.displayName??value.title,80)||name,description:clean(value.description,300),
    version:clean(value.version,32)||"本地",source:value.skills,origin:clean(value.origin,190)||undefined};
}
const missing=(e:unknown)=>(e as NodeJS.ErrnoException).code==="ENOENT";
async function optional(file:string){
  try{return await checked(file,false);}catch(e){if(missing(e))return "";throw e;}
}

// Packages are copied, never executed. Only validated skills are exposed to OpenCode.
// The activation marker gates all skills together and is written only after approval.
export class PluginLibrary {
  constructor(private root:string){}
  private async base(){
    await mkdir(this.root,{recursive:true});
    return realpath(this.root);
  }
  private async folder(name:string){
    if(typeof name!=="string")throw new Error("无效插件");
    const target=await checked(path.join(await this.base(),validateSkillName(name)));
    const meta=await manifest(path.join(target,"plugin.json"));
    if(meta.name!==name)throw new Error("插件标识与目录不一致");
    return {target,meta,library:new SkillLibrary(path.join(target,"library"))};
  }
  async list(activeOnly=false):Promise<PluginInfo[]>{
    const entries:PluginInfo[]=[];
    const base=await this.base();
    for(const dir of await readdir(base,{withFileTypes:true})){
      if(!dir.isDirectory()||dir.name.startsWith("."))continue;
      const enabled=!!await optional(path.join(base,dir.name,"active"));
      if(activeOnly&&!enabled)continue;
      const {meta,library}=await this.folder(dir.name);
      const skills=(await library.list()).filter(item=>item.enabled).map(item=>item.name);
      entries.push({name:meta.name,title:meta.title,description:meta.description,version:meta.version,
        skills,installed:true,enabled,origin:meta.origin});
    }
    if(activeOnly)return entries;
    for(const item of bundled)if(!entries.some(p=>p.name===item.name))
      entries.push({...item,version:"1.0",skills:item.skills.map(([name])=>name),enabled:false,installed:false});
    return entries;
  }
  async install(input:{builtin:string}|{directory:string;origin?:string}){
    const base=await this.base();
    const stage=await mkdtemp(path.join(base,".install-"));
    const library=new SkillLibrary(path.join(stage,"library"));
    try{
      let meta:{name:string;version:string;title:string;description:string;origin?:string};
      if("builtin" in input){
        const entry=bundled.find(p=>p.name===input.builtin);
        if(!entry)throw new Error("未知内置插件");
        meta={name:entry.name,title:entry.title,description:entry.description,version:"1.0"};
        for(const [name,text] of entry.skills){
          const dir=path.join(stage,name);
          await mkdir(dir);
          await writeFile(path.join(dir,"SKILL.md"),"---\nname: "+name+"\ndescription: "+text+"\n---\n"+text+"\n");
          await library.install(name,dir);await library.setEnabled(name,true);
          await rm(dir,{recursive:true});
        }
      }else{
        const root=await importRoot(input.directory);
        const file=await optional(path.join(root,".plugin","plugin.json"))||
          await optional(path.join(root,".codex-plugin","plugin.json"))||path.join(root,"plugin.json");
        const source=await manifest(file);
        if(source.source!==undefined&&!["skills","skills/","./skills","./skills/"].includes(source.source))
          throw new Error("目前仅支持插件内的 skills/ 目录");
        if(bundled.some(p=>p.name===source.name))throw new Error("该标识由内置插件使用");
        const {name,title,description,version}=source;
        meta={name,title,description,version,origin:input.origin};
        const dir=await checked(path.join(root,"skills"));
        const items=await readdir(dir,{withFileTypes:true});
        if(!items.length||items.length>16)throw new Error("每个插件需包含 1 到 16 个技能");
        for(const item of items){
          if(!item.isDirectory()||item.isSymbolicLink())throw new Error("技能目录包含非目录项或链接");
          await library.install(item.name,path.join(dir,item.name));
          await library.setEnabled(item.name,true);
        }
      }
      const destination=path.join(base,meta.name);
      if(await lstat(destination).catch(e=>{if(!missing(e))throw e;}))throw new Error("此插件已安装");
      await writeFile(path.join(stage,"plugin.json"),JSON.stringify(meta),{flag:"wx"});
      await rename(stage,destination);
    }finally{await rm(stage,{recursive:true,force:true});}
  }
  async activate(name:string,enable:boolean,confirm:(summary:string)=>Promise<boolean>){
    const {target,library,meta}=await this.folder(name);
    const marker=path.join(target,"active");
    if(!enable){if(await optional(marker))await unlink(marker);return;}
    const reports=[];
    for(const item of await library.list()){
      const audit=await library.audit(item.name);
      if(audit.issues.some(i=>i.risk==="链接文件"||i.risk==="特殊文件"))throw new Error("插件包含不安全文件");
      reports.push(item.name+" · "+audit.files+" 个文件 "+audit.issues.slice(0,5).map(i=>i.risk).join("、"));
    }
    if(reports.length&&await confirm([meta.origin,...reports].filter(Boolean).join("\n")))await writeFile(marker,"enabled",{flag:"wx"});
  }
  async remove(name:string){
    const {target}=await this.folder(name);
    if(await optional(path.join(target,"active")))throw new Error("请先停用插件");
    await rm(target,{recursive:true});
  }
  async native(excluded:Set<string>){
    const directories:string[]=[];
    const ids=new Set(excluded);
    for(const plugin of await this.list(true)){
      if(plugin.skills.some(id=>ids.has(id)))throw new Error("插件技能名称冲突，请停用重复项："+plugin.name);
      const {library}=await this.folder(plugin.name);
      for(const id of plugin.skills)ids.add(id);
      directories.push(await library.nativeDirectory());
    }
    return {directories,ids};
  }
}
