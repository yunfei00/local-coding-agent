import {app, ipcMain, type BrowserWindow, type IpcMainInvokeEvent} from "electron";
import path from "node:path";
import {pathToFileURL} from "node:url";
import type {IPty} from "node-pty";

// Only the main window can attach a manually opened terminal. It is never an Agent tool.
export function registerProjectTerminal(window:()=>BrowserWindow|null|undefined,
  project:()=>Promise<{id?:unknown;path?:unknown}|undefined>){
  type Session={pty?:IPty;pending:number};
  const sessions=new Map<string,Session>();
  function verify(event:IpcMainInvokeEvent,id:string){
    const host=window()?.webContents;
    const expected=process.env.VITE_DEV_SERVER_URL||pathToFileURL(path.join(__dirname,"..","dist","index.html")).href;
    if(!host||host!==event.sender||!event.senderFrame||host.mainFrame!==event.senderFrame||
      event.senderFrame.url!==new URL(expected).href||typeof id!=="string"||!/^[a-f0-9-]{36}$/.test(id))
      throw new Error("终端请求来源无效");
  }
  function size(cols:number,rows:number){
    if(!Number.isInteger(cols)||!Number.isInteger(rows)||cols<2||cols>1000||rows<1||rows>500)
      throw new Error("终端尺寸无效");
    return {cols,rows};
  }
  function close(id:string){
    const session=sessions.get(id);
    sessions.delete(id);
    if(session?.pty) session.pty.kill();
  }
  function closeAll(){
    for(const id of sessions.keys())close(id);
  }
  app.on("before-quit",closeAll);
  ipcMain.handle("terminal:open",async(event,id:string,projectId:string,cols:number,rows:number)=>{
    verify(event,id);
    const dimensions=size(cols,rows);
    if(sessions.size>=4||sessions.has(id))throw new Error("最多同时打开 4 个终端");
    const session:Session={pending:0};
    sessions.set(id,session);
    try{
      const active=await project();
      if(!active||!projectId||active.id!==projectId||typeof active.path!=="string"||!path.isAbsolute(active.path))
        throw new Error("当前工程已改变，请重新打开终端");
      const win=process.platform==="win32";
      const program=win?path.join(process.env.SystemRoot||"C:\\Windows","System32","WindowsPowerShell","v1.0","powershell.exe"):
        process.platform==="darwin"?"/bin/zsh":"/bin/bash";
      // Do not copy model, proxy or application credentials into the shell.
      const env:Record<string,string>={TERM:"xterm-256color",COLORTERM:"truecolor"};
      for(const [key,value] of Object.entries(process.env)){
        if(value&&/^(path|pathext|systemroot|windir|comspec|userprofile|username|user|home|homedrive|homepath|localappdata|appdata|programdata|programfiles(\(x86\))?|temp|tmp|tmpdir|lang|lc_\w+|display|wayland_display|xdg_runtime_dir|psmodulepath|os|computername|processor_architecture)$/i.test(key))
          env[key]=value;
      }
      // ConPTY's worker thread and native module both need a real path outside the ASAR.
      const {spawn}:typeof import("node-pty")=app.isPackaged
        ?require(path.join(process.resourcesPath,"app.asar.unpacked","node_modules","node-pty"))
        :await import("node-pty");
      if(sessions.get(id)!==session)return;
      verify(event,id);
      const pty=spawn(program,win?["-NoLogo","-NoProfile"]:[],{cwd:active.path,...dimensions,env,name:"xterm-256color"});
      session.pty=pty;
      const emit=(data:string,exit?:number)=>{
        if(sessions.get(id)===session&&!event.sender.isDestroyed())event.sender.send("terminal:output",id,data,exit);
      };
      pty.onData(data=>{
        session.pending+=data.length;
        if(session.pending>256*1024)pty.pause();
        emit(data);
      });
      pty.onExit(({exitCode})=>{
        emit("",exitCode);
        if(sessions.get(id)===session)sessions.delete(id);
      });
    }catch(error){if(sessions.get(id)===session)close(id);throw error;}
  });
  ipcMain.handle("terminal:control",(event,id:string,op:string,value:unknown,rows:number)=>{
    verify(event,id);
    if(op==="close")return close(id);
    const session=sessions.get(id);
    if(!session?.pty)return;
    if(op==="input"&&typeof value==="string"&&value.length<=65536)session.pty.write(value);
    else if(op==="resize"&&typeof value==="number"){size(value,rows);session.pty.resize(value,rows);}
    else if(op==="ack"&&typeof value==="number"&&Number.isSafeInteger(value)&&value>0){
      const backlog=session.pending;
      session.pending=Math.max(0,backlog-value);
      if(backlog>65536&&session.pending<=65536)session.pty.resume();
    }else throw new Error("终端操作无效");
  });
  return closeAll;
}
