import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {realpath,readdir,stat,writeFile,readFile} from "node:fs/promises";
import path from "node:path";
import {isScopedResource} from "./openCodePermissions";

const exec=promisify(execFile);
const MAX_READ_FILES=40;
const MAX_FILE_BYTES=256_000;

export async function scheduledFiles(root:string, entries:string[]) {
  root=await realpath(root);
  const files=new Set<string>();
  const queue=[...entries];
  let examined=0;
  while(queue.length && files.size<MAX_READ_FILES && examined++<400){
    const relative=queue.shift()!;
    if(!isScopedResource(root,relative)) continue;
    const filename=path.resolve(root,relative);
    if(path.relative(filename,await realpath(filename))) continue;
    const info=await stat(filename);
    if(info.isDirectory()){
      for(const child of (await readdir(filename,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
        if(queue.length>=400) break;
        if(!child.name.startsWith(".") && child.name!=="node_modules" && (child.isFile()||child.isDirectory()))
          queue.push(path.join(relative,child.name));
      }
    }else if(info.isFile() && info.size<=MAX_FILE_BYTES){
      files.add(path.relative(root,filename));
    }
  }
  return [...files];
}

export async function scheduledGitEvidence(root:string,signal:AbortSignal) {
  const args=[["status","--porcelain=v1","--untracked-files=no"],["log","-8","--format=%h %as %s"]];
  const output=await Promise.all(args.map(async command=>(await exec("git",[
    "--no-pager","-c","core.fsmonitor=false","-c","core.hooksPath="+path.join(root,".lca-no-git-hooks"),"-C",root,...command,
  ],{signal,windowsHide:true,timeout:4000,maxBuffer:40_000,env:{...process.env,GIT_OPTIONAL_LOCKS:"0"}})).stdout));
  return output.join("\n").slice(0,12000);
}

export async function saveScheduledReport(root:string,dir:string,runId:string,body:string,signal:AbortSignal) {
  root=await realpath(root);
  if (!/^[a-f0-9]{32}$/.test(runId) || !isScopedResource(root,dir)) throw new Error("报告目录不可用");
  const target=path.resolve(root,dir,`scheduled-${runId}.md`);
  if(!isScopedResource(root,target) || path.relative(path.dirname(target),await realpath(path.dirname(target))))
    throw new Error("报告目录不可用");
  const text=body.trim().slice(0,64000)+"\n";
  signal.throwIfAborted();
  await writeFile(target,text,{encoding:"utf8",flag:"wx",mode:0o600});
  if(await readFile(target,"utf8")!==text) throw new Error("报告内容校验失败");
  return path.relative(root,target);
}
