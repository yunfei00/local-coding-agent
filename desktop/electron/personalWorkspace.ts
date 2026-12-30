import {app,dialog,ipcMain,safeStorage,type BrowserWindow,type IpcMainInvokeEvent} from "electron";
import {existsSync} from "node:fs";
import {mkdtemp,rm} from "node:fs/promises";
import {randomUUID} from "node:crypto";
import {pathToFileURL} from "node:url";
import path from "node:path";
import {readProtectedJSON,writeProtectedCipher} from "./vaultFile";
import {OwnedCleanupError} from "./ownedEngineLifecycle";
import type {PluginLibrary} from "./pluginLibrary";

type Runner=(temp:string,profile:string,prompt:string,signal:AbortSignal,onText:(text:string)=>void)=>Promise<void>;
function personalFile(name:string){
  if(name!=="finance"&&name!=="space")throw new Error("未知数据类型");
  if(!safeStorage.isEncryptionAvailable()||process.platform==="linux"&&safeStorage.getSelectedStorageBackend()==="basic_text")
    throw new Error("当前系统不支持安全存储，已停止访问个人数据。");
  return path.join(app.getPath("userData"),"personal-"+name+".json");
}
function snapshot(file:string){
  if(!existsSync(file))return {revision:"",content:""};
  const data=readProtectedJSON<{revision:string;content:string}>(file,x=>safeStorage.decryptString(x),"flat");
  if(!data.revision||!data.content)throw new Error("无法读取本地数据，未覆盖原文件");
  return data;
}
export function registerPersonalWorkspace(window:()=>BrowserWindow|null,plugins:PluginLibrary,
  mutate:<T>(fn:()=>Promise<T>)=>Promise<T>,run:Runner){
  let active:{controller:AbortController;done:Promise<void>;id:string}|undefined;
  function verify(event:IpcMainInvokeEvent){
    const web=window()?.webContents;
    const url=process.env.VITE_DEV_SERVER_URL||pathToFileURL(path.join(__dirname,"..","dist","index.html")).href;
    if(!web||event.sender!==web||!event.senderFrame||event.senderFrame!==web.mainFrame||event.senderFrame.url!==new URL(url).href)
      throw new Error("请求来源无效");
  }
  ipcMain.handle("personal:data",(event,name:string,revision?:string,content?:string)=>{
    verify(event);
    const file=personalFile(name),current=snapshot(file);
    if(content===undefined)return current;
    if(revision!==current.revision)throw new Error("数据已更改，请关闭页面后重新打开");
    if(typeof content!=="string"||!content||Buffer.byteLength(content)>6*1024*1024)
      throw new Error("此分区最多保存 6 MiB，请先导出并清理不需要的内容。");
    const next={revision:randomUUID(),content};
    writeProtectedCipher(file,safeStorage.encryptString(JSON.stringify(next)).toString("base64"));
    return next;
  });
  ipcMain.handle("personal:plugins",async(event,action:string,name:string)=>{
    verify(event);
    if(action==="list")return plugins.list();
    let folder:string|undefined;
    if(action==="import"){
      const result=await dialog.showOpenDialog({title:"选择包含插件清单和 skills 的文件夹",properties:["openDirectory"]});
      if(result.canceled||!result.filePaths[0])return plugins.list();
      folder=result.filePaths[0];
    }
    return mutate(async()=>{
      if(action==="install")await plugins.install({builtin:name});
      else if(action==="import"&&folder)await plugins.install({directory:folder});
      else if(action==="remove")await plugins.remove(name);
      else if(action==="enable"||action==="disable"){
        await plugins.activate(name,action==="enable",async summary=>(await dialog.showMessageBox({
          type:"warning",message:"允许 OpenCode 在工程对话中使用此插件？",
          detail:"仅启用来自可信来源的技能。插件指令可能影响模型行为，工具仍受权限控制。\n"+summary,
          buttons:["取消","启用插件"],defaultId:0,cancelId:0
        })).response===1);
      }else throw new Error("不支持的插件操作");
      return plugins.list();
    });
  });
  ipcMain.handle("personal:chat",async(event,id:string,profile:string,prompt:string)=>{
    verify(event);
    if(active)throw new Error("已有临时聊天正在回复");
    if(typeof id!=="string"||!/^[-a-f0-9]{36}$/.test(id)||typeof profile!=="string"||!profile||
      typeof prompt!=="string"||!prompt.trim()||Buffer.byteLength(prompt)>65536)throw new Error("消息过长或未选择模型");
    const controller=new AbortController();
    const done=(async()=>{
      const temp=await mkdtemp(path.join(app.getPath("temp"),"lca-personal-"));
      let keep=false;
      try{
        await run(temp,profile,prompt,controller.signal,text=>{
          if(controller.signal.aborted)return;
          verify(event);
          event.sender.send("personal:text",id,text);
        });
      }catch(error){
        keep=error instanceof OwnedCleanupError;
        if(keep||!controller.signal.aborted)throw error;
      }finally{
        if(!keep)await rm(temp,{recursive:true,force:true,maxRetries:4});
      }
    })();
    active={controller,done,id};
    try{await done;return controller.signal.aborted?"cancelled":"complete";}
    finally{active=undefined;}
  });
  ipcMain.handle("personal:cancel",(event,id:string)=>{verify(event);if(active?.id===id)active.controller.abort();});
  return async()=>{active?.controller.abort();await active?.done.catch(()=>{});};
}
