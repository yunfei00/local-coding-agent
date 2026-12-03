/* NSIS does not relay the Electron inspector's stderr to Playwright.
   Connect directly to the actual extracted child on reserved loopback ports. */
const {spawn,spawnSync}=require("node:child_process");
const {createServer}=require("node:net");
const {chromium}=require("../../../desktop/node_modules/playwright-core");

async function ports(){
  const reservations=[createServer(),createServer()];
  try{
    await Promise.all(reservations.map(server=>new Promise((resolve,reject)=>
      server.once("error",reject).listen(0,"127.0.0.1",resolve))));
    return reservations.map(server=>server.address().port);
  }finally{reservations.forEach(server=>server.close());}
}

async function launchPortable(executable,env,args=[]) {
  const [nodePort,cdpPort]=await ports();
  const child=spawn(executable,[`--inspect=127.0.0.1:${nodePort}`,`--remote-debugging-port=${cdpPort}`,"--remote-debugging-address=127.0.0.1",...args],{
    env,windowsHide:true,stdio:"ignore",
  });
  let exited=false,failure;
  const terminated=new Promise(resolve=>{
    child.once("error",error=>{failure=error;exited=true;resolve();});
    child.once("exit",()=>{exited=true;resolve();});
  });
  let socket,browser,nextId=0;
  const pending=new Map();
  const kill=()=>{
    if(!exited&&child.pid)spawnSync("taskkill.exe",["/PID",String(child.pid),"/T","/F"],{windowsHide:true,stdio:"ignore",timeout:10000});
  };
  const expression=(code)=>new Promise((resolve,reject)=>{
    const id=++nextId;
    const timer=setTimeout(()=>{pending.delete(id);reject(Error("Portable inspector evaluation timed out"));},10000);
    pending.set(id,result=>{
      clearTimeout(timer);
      if(result.error||result.result?.exceptionDetails)reject(Error("Portable inspector could not evaluate the test action"));
      else resolve(result.result?.result?.value);
    });
    socket.send(JSON.stringify({id,method:"Runtime.evaluate",params:{expression:code,returnByValue:true,awaitPromise:true}}));
  });
  try{
    let inspector;
    for(const deadline=Date.now()+75000;Date.now()<deadline&&!exited;){
      try{
        const targets=await fetch(`http://127.0.0.1:${nodePort}/json/list`,{signal:AbortSignal.timeout(1000)}).then(r=>r.json());
        inspector=targets[0]?.webSocketDebuggerUrl;
        if(inspector)break;
      }catch{}
      await new Promise(resolve=>setTimeout(resolve,250));
    }
    if(!inspector)throw failure??Error("Portable Electron inspector did not start");
    const inspectorUrl=new URL(inspector);
    if(inspectorUrl.hostname!=="127.0.0.1" || Number(inspectorUrl.port)!==nodePort)throw Error("Unexpected test inspector");
    socket=new WebSocket(inspector);
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error("Portable inspector connection timed out")),5000);
      socket.addEventListener("open",()=>{clearTimeout(timer);resolve();},{once:true});
      socket.addEventListener("error",()=>{clearTimeout(timer);reject(Error("Portable inspector connection failed"));},{once:true});
    });
    socket.addEventListener("message",event=>{
      const reply=JSON.parse(event.data);
      const settle=pending.get(reply.id);
      if(settle){pending.delete(reply.id);settle(reply);}
    });
    const cdp=`http://127.0.0.1:${cdpPort}`;
    for(const deadline=Date.now()+25000;Date.now()<deadline&&!exited;){
      try{
        if((await fetch(cdp+"/json/version",{signal:AbortSignal.timeout(1000)})).ok)break;
      }catch{}
      await new Promise(resolve=>setTimeout(resolve,250));
    }
    browser=await chromium.connectOverCDP(cdp,{timeout:20000});
    return {
      evaluate:(callback,arg)=>expression(`(${callback})(process.mainModule.require("electron"),${JSON.stringify(arg ?? null)})`),
      async firstWindow(){
        const context=browser.contexts()[0];
        return context.pages()[0]??context.waitForEvent("page",{timeout:20000});
      },
      async close(){
        try{
          if(!exited)await expression('setTimeout(() => process.mainModule.require("electron").app.quit(), 50); true');
        }finally{
          socket?.close();
          await browser?.close().catch(()=>{});
          let timer;
          try{await Promise.race([terminated,new Promise((_resolve,reject)=>{timer=setTimeout(()=>reject(Error("Portable process did not exit")),30000);})]);}
          catch(error){kill();throw error;}finally{clearTimeout(timer);}
        }
      },
    };
  }catch(error){socket?.close();await browser?.close().catch(()=>{});kill();throw error;}
}

module.exports={launchPortable};
