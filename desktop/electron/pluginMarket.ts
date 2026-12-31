import {createHash} from "node:crypto";
import {mkdir,mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {decodeGitHub,githubFetch,GitHubTransportError,object,validateRepo,type GitHubAccount} from "./githubAccount";
import {validateSkillName} from "./skillLibrary";
import type {PluginLibrary} from "./pluginLibrary";

type BlobEntry={path:string;size:number;sha:string;mode:string};
export type MarketEntry={name:string;category:string;skills:string[];reason:string};
export type Catalog={repo:string;revision:string;entries:MarketEntry[]};
export type MarketChoice={revision:string;repo:string;name:string;skills:string[]};
type Available=MarketEntry&{folder:string;manifest:string};
type Snapshot={catalog:Catalog;blobs:Map<string,BlobEntry>;available:Available[]};
const hash=/^[0-9a-f]{40}$/;
const maxBytes=16*1024*1024;
function safePath(value:string){
  return value.length<=320&&value.split("/").every(p=>p.length>0&&p.length<=180&&!p.startsWith(".")&&
    !/[\\:\x00-\x1f<>|?*"%]/.test(p)&&!/[. ]$/.test(p)&&!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p));
}
function indexTree(raw:Buffer){
  const tree=object(decodeGitHub(raw));
  if(tree.truncated!==false||!Array.isArray(tree.tree)||tree.tree.length>30000)throw new Error("仓库目录过大或不完整，请使用独立插件仓库");
  const files=new Map<string,BlobEntry>();
  for(const value of tree.tree){
    const row=object(value);
    if(row.type==="tree")continue;
    if(typeof row.path!=="string"||typeof row.sha!=="string"||!hash.test(row.sha)||files.has(row.path))
      throw new Error("仓库文件索引无效");
    files.set(row.path,{path:row.path,sha:row.sha,size:typeof row.size==="number"?row.size:-1,mode:String(row.mode)});
  }
  return files;
}
function regular(blob:BlobEntry|undefined,max:number):asserts blob is BlobEntry{
  if(!blob||!["100644","100755"].includes(blob.mode)||!Number.isSafeInteger(blob.size)||blob.size<0||blob.size>max)
    throw new Error("文件缺失、过大或包含链接与子模块，已停止安装");
}
function availableEntries(data:unknown,files:Map<string,BlobEntry>){
  const entries=object(data).plugins;
  if(!Array.isArray(entries)||entries.length>500)throw new Error("插件市场清单无效或超过 500 项");
  const seen=new Set<string>(),result:Available[]=[];
  for(const value of entries){
    const item=object(value),source=typeof item.source==="string"?{source:"local",path:item.source}:object(item.source);
    const policy=object(item.policy??{});
    if(policy.installation!==undefined&&!["AVAILABLE","INSTALLED_BY_DEFAULT"].includes(String(policy.installation)))continue;
    if(typeof item.name!=="string"||!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(item.name)||item.name.length>64)continue;
    if(seen.has(item.name))throw new Error("插件市场包含重复标识");
    seen.add(item.name);
    const local=source.source==="local"&&typeof source.path==="string"&&source.path.startsWith("./");
    const folder=local?String(source.path).slice(2).replace(/\/$/,""):"";
    const supported=local&&safePath(folder);
    const manifest=supported?[".codex-plugin/plugin.json","plugin.json",".plugin/plugin.json"].map(p=>folder+"/"+p).find(f=>files.has(f))||"":"";
    const skills:string[]=[];
    if(manifest){
      const prefix=folder+"/skills/";
      for(const file of files.keys()){
        if(!file.startsWith(prefix))continue;
        const parts=file.slice(prefix.length).split("/");
        if(parts.length===2&&parts[1]==="SKILL.md"&&/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(parts[0]))skills.push(parts[0]);
      }
    }
    const reason=!supported?"不支持跨仓库或外部安装源":!manifest?"缺少支持的插件清单":
      policy.authentication==="ON_INSTALL"?"需要原服务连接器":!skills.length?"没有可独立安装的技能":"";
    result.push({name:item.name,category:typeof item.category==="string"?item.category.slice(0,60):"",reason,skills,folder,manifest});
  }
  return result.sort((a,b)=>Number(!!a.reason)-Number(!!b.reason));
}

export class PluginMarket {
  private current?:Snapshot;
  private busy=false;
  constructor(private account:Pick<GitHubAccount,"metadata"|"publicBlob">,private request:typeof fetch){}
  private async download(repo:string,revision:string,file:BlobEntry|undefined,limit:number,bulk=false){
    regular(file,limit);
    const url="https://raw.githubusercontent.com/"+repo+"/"+revision+"/"+file.path.split("/").map(encodeURIComponent).join("/");
    // Fetch public bytes at a pinned revision. Never pass OAuth credentials to the CDN.
    const getBlob=()=>this.account.publicBlob(repo,file.sha,limit);
    // Small installs can work entirely on api.github.com. For large ones,
    // prefer public CDN reads to avoid exhausting the anonymous API budget.
    const bytes=bulk?await githubFetch(this.request,url,{},limit,false).catch(error=>{
      if(error instanceof GitHubTransportError)return getBlob();
      throw error;
    }):await getBlob();
    const id=createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex");
    if(bytes.length!==file.size||id!==file.sha)throw new Error("文件内容与 GitHub 提交不一致，已取消安装");
    return bytes;
  }
  async browse(repo:string):Promise<Catalog>{
    validateRepo(repo);
    if(this.busy)throw new Error("请等待当前安装完成");
    const head=await this.account.metadata(repo);
    const value=head.toString("utf8").trim();
    const revision=hash.test(value)?value:object(decodeGitHub(head)).sha;
    if(typeof revision!=="string"||!hash.test(revision))throw new Error("GitHub 提交编号无效");
    const blobs=indexTree(await this.account.metadata(repo,revision));
    const index=blobs.get(".agents/plugins/marketplace.json");
    if(!index)throw new Error("未找到 .agents/plugins/marketplace.json，请使用提供市场清单的公开仓库");
    const available=availableEntries(decodeGitHub(await this.download(repo,revision,index,512*1024)),blobs);
    const catalog={repo,revision,entries:available.map(({name,category,skills,reason})=>({name,category,skills,reason}))};
    this.current={catalog,available,blobs};
    return catalog;
  }
  async install(choice:MarketChoice,library:PluginLibrary,mutate:<T>(fn:()=>Promise<T>)=>Promise<T>){
    const cache=this.current;
    if(this.busy)throw new Error("请等待当前安装完成");
    if(!cache||cache.catalog.revision!==choice.revision||cache.catalog.repo!==choice.repo)
      throw new Error("市场内容已更新，请重新加载");
    const item=cache.available.find(p=>p.name===choice.name);
    if(!item||item.reason||!Array.isArray(choice.skills)||!choice.skills.length||choice.skills.length>16||
      new Set(choice.skills).size!==choice.skills.length||choice.skills.some(s=>!item.skills.includes(s)))
      throw new Error("请选择当前市场提供的 1 至 16 个可用技能");
    const {repo,revision}=cache.catalog;
    const ids=choice.skills.map(validateSkillName);
    const files:{rel:string;file:BlobEntry}[]=[];
    const known=new Set<string>();
    let size=0;
    for(const file of cache.blobs.values()){
      if(!file.path.startsWith(item.folder+"/skills/"))continue;
      const rel=file.path.slice(item.folder.length+1);
      if(!ids.includes(rel.split("/")[1]))continue;
      regular(file,maxBytes);
      if(!safePath(rel)||known.has(rel.toLowerCase()))throw new Error("技能包含不安全路径或重名文件");
      known.add(rel.toLowerCase());
      size+=file.size;
      if(size>maxBytes||files.length>=256)throw new Error("技能包超过 16 MiB 或 256 个文件，请减少选择");
      files.push({rel,file});
    }
    this.busy=true;
    let root:string|undefined;
    try{
      const data=await this.download(repo,revision,cache.blobs.get(item.manifest),65536);
      const manifest=object(decodeGitHub(data));
      if(manifest.name!==item.name)throw new Error("插件标识与市场清单不一致");
      if(manifest.skills!==undefined&&!["skills","skills/","./skills","./skills/"].includes(String(manifest.skills)))
        throw new Error("不支持此插件的技能目录");
      const dir=root=await mkdtemp(path.join(tmpdir(),"lca-market-"));
      await writeFile(path.join(dir,"plugin.json"),data,{flag:"wx"});
      const deadline=Date.now()+180000;
      for(let i=0;i<files.length;i+=6){
        if(Date.now()>=deadline)throw new Error("下载超时，请检查网络");
        const results=await Promise.allSettled(files.slice(i,i+6).map(async({file,rel})=>{
          const target=path.join(dir,rel);
          const bytes=await this.download(repo,revision,file,file.size,files.length>8);
          await mkdir(path.dirname(target),{recursive:true});
          await writeFile(target,bytes,{flag:"wx"});
        }));
        for(const row of results)if(row.status==="rejected")throw row.reason;
      }
      await mutate(()=>library.install({directory:dir,origin:repo+"@"+revision}));
      return await library.list();
    }finally{
      this.busy=false;
      if(root)await rm(root,{recursive:true,force:true,maxRetries:3});
    }
  }
}
