/* Uses a real CONNECT proxy, TLS origin, Electron settings and built-in updater. */
const assert=require("node:assert/strict");
const {createHash,createHmac,randomBytes}=require("node:crypto");
const {execFileSync}=require("node:child_process");
const fs=require("node:fs");
const net=require("node:net");
const https=require("node:https");
const tls=require("node:tls");
const os=require("node:os");
const path=require("node:path");
const {_electron}=require("../../desktop/node_modules/playwright-core");
const {launchPortable}=require("./opencode/portable-electron.cjs");
const {closeOwnedApplication}=require("./live_gui_guard.cjs");

const root=path.resolve(__dirname,"../..");
const exe=process.argv.find(value=>value.startsWith("--exe="))?.slice(6);
const temporary=fs.mkdtempSync(path.join(os.tmpdir(),"lca-proxy-proof-"));
const username="Fixture";
const password=Array.from([80,97,115,115,119,111,114,100],value=>String.fromCharCode(value)).join("");
const basic="Basic "+Buffer.from(username+":"+password).toString("base64");
const report={status:"FAIL",basic:0,ntlm:{type1:0,type3:0},origins:[],checks:[]};
const sockets=new Set();
const track=socket=>{sockets.add(socket);socket.once("close",()=>sockets.delete(socket));};
const hostNames=["api.github.com","github.com","release-assets.githubusercontent.com","codeload.github.com","proxy-test.lca.invalid"];
const digest=buffer=>createHash("sha256").update(buffer).digest("hex");
const installBytes=Buffer.from("Isolated download verification bytes; never executed.\n".repeat(1000));
const version="98.0.0";
const exeName=`Local-Coding-Agent-${version}-x64-Setup.exe`;
const portableName=exeName.replace("Setup","Portable");
const base="https://github.com/yunfei00/local-coding-agent/releases/download/v"+version+"/";
const runtimeVersion="v98.0.0";
const runtimeAsset="opencode-windows-x64.zip";
const runtimePath="/anomalyco/opencode/releases/download/"+runtimeVersion+"/"+runtimeAsset;
const listen=server=>new Promise(resolve=>server.listen(0,"127.0.0.1",()=>resolve(server.address().port)));
let app;
let wrongSum=false,waitDownload=false,downloadStarted=false,denyUpdateMetadata=false;

function createCertificates(){
  const git=execFileSync("git",["--exec-path"],{encoding:"utf8"}).trim();
  const bundled=path.resolve(git,"../../../usr/bin/openssl.exe");
  const openssl=fs.existsSync(bundled)?bundled:"openssl";
  const run=(...args)=>execFileSync(openssl,args,{cwd:temporary,stdio:"pipe",windowsHide:true});
  fs.writeFileSync(path.join(temporary,"root.cnf"),"[req]\ndistinguished_name=dn\nx509_extensions=ca\n[dn]\n[ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n");
  run("req","-x509","-newkey","rsa:2048","-nodes","-keyout","ca.key","-out","ca.pem","-days","1",
    "-subj","/CN=LCA isolated fixture CA","-config","root.cnf");
  run("req","-new","-newkey","rsa:2048","-nodes","-keyout","site.key","-out","site.csr","-subj","/CN=proxy-test.lca.invalid");
  fs.writeFileSync(path.join(temporary,"leaf.ext"),"subjectAltName="+hostNames.map(host=>"DNS:"+host).join(",")+",IP:127.0.0.1\n");
  run("x509","-req","-in","site.csr","-CA","ca.pem","-CAkey","ca.key","-CAcreateserial","-out","site.pem","-days","1","-extfile","leaf.ext");
}

const certificate=()=>({
  key:fs.readFileSync(path.join(temporary,"site.key")),cert:fs.readFileSync(path.join(temporary,"site.pem")),
});
function serveOrigin(skillArchive){
  return https.createServer(certificate(),(request,response)=>{
    assert(!request.headers["proxy-authorization"],"Proxy credentials reached target");
    report.origins.push([request.headers.host,request.url]);
    if(request.headers.host==="api.github.com" && !request.headers["user-agent"]){
      response.writeHead(403).end("GitHub API requires User-Agent");
      return;
    }
    if(request.url==="/repos/yunfei00/local-coding-agent/releases/latest"){
      if(denyUpdateMetadata && request.method==="GET"){
        response.writeHead(403).write("fixture refused update metadata");
        return;
      }
      response.setHeader("content-type","application/json");
      return response.end(JSON.stringify({tag_name:"v"+version,assets:[
        ...[exeName,portableName].map(name=>({name,browser_download_url:base+name,size:installBytes.length})),
        {name:"SHA256SUMS.txt",browser_download_url:base+"SHA256SUMS.txt",size:150},
      ]}));
    }
    if(request.url==="/repos/anomalyco/opencode/releases/latest"){
      response.setHeader("content-type","application/json");
      return response.end(JSON.stringify({tag_name:runtimeVersion,assets:[{name:runtimeAsset,
        browser_download_url:"https://github.com"+runtimePath,size:installBytes.length,digest:"sha256:"+"0".repeat(64)}]}));
    }
    if(request.url===runtimePath){
      response.writeHead(302,{location:"https://release-assets.githubusercontent.com/fixture/"+runtimeAsset});
      return response.end();
    }
    if(request.url==="/fixture/"+runtimeAsset)return response.end(installBytes);
    if(request.headers.host==="codeload.github.com")return response.end(skillArchive);
    if(request.url?.startsWith("/yunfei00/local-coding-agent/releases/download/")){
      response.writeHead(302,{location:"https://release-assets.githubusercontent.com/fixture/"+request.url.split("/").at(-1)});
      return response.end();
    }
    if(request.url==="/fixture/SHA256SUMS.txt"){
      const hash=wrongSum?"0".repeat(64):digest(installBytes);
      return response.end([exeName,portableName].map(name=>hash+"  "+name+"\n").join(""));
    }
    if([exeName,portableName].some(name=>request.url==="/fixture/"+name)){
      response.writeHead(200,{"content-length":installBytes.length});
      downloadStarted=true;
      if(waitDownload){response.write(installBytes.subarray(0,1000));return;}
      return response.end(installBytes);
    }
    response.end("fixture reached");
  });
}

function ntlmChallenge(nonce){
  const domain=Buffer.from("FIXTURE","utf16le");
  const av=(id,bytes)=>{
    const pair=Buffer.alloc(4);
    pair.writeUInt16LE(id);pair.writeUInt16LE(bytes.length,2);
    return Buffer.concat([pair,bytes]);
  };
  const time=Buffer.alloc(8);
  time.writeBigUInt64LE(BigInt(Date.now())*10000n+116444736000000000n);
  const target=Buffer.concat([av(1,Buffer.from("LCAFIXTURE","utf16le")),av(2,domain),
    av(3,Buffer.from("proxy-test.lca.invalid","utf16le")),av(4,Buffer.from("lca.invalid","utf16le")),
    av(7,time),Buffer.alloc(4)]);
  const packet=Buffer.alloc(56);
  packet.write("NTLMSSP\0",0,"ascii");packet.writeUInt32LE(2,8);
  packet.writeUInt16LE(domain.length,12);packet.writeUInt16LE(domain.length,14);packet.writeUInt32LE(packet.length,16);
  packet.writeUInt32LE(0xe28a8233,20);
  nonce.copy(packet,24);
  packet.writeUInt16LE(target.length,40);packet.writeUInt16LE(target.length,42);packet.writeUInt32LE(packet.length+domain.length,44);
  Buffer.from([10,0,0x61,0x4a,0,0,0,15]).copy(packet,48);
  return Buffer.concat([packet,domain,target]).toString("base64");
}

function proofPacket(packet,nonce){
  const field=offset=>packet.subarray(packet.readUInt32LE(offset+4),packet.readUInt32LE(offset+4)+packet.readUInt16LE(offset));
  const account=field(36).toString("utf16le"),domain=field(28).toString("utf16le"),response=field(20);
  if(account.toUpperCase()!==username.toUpperCase()||domain.toUpperCase()!=="FIXTURE"||response.length<=24)return false;
  // NT hash of the fixture password from MS-NLMP example vectors.
  const hash=Buffer.from("a4f49c406510bdcab6824ee7c30fd852","hex");
  const key=createHmac("md5",hash).update(Buffer.from(account.toUpperCase()+domain,"utf16le")).digest();
  return response.subarray(0,16).equals(createHmac("md5",key).update(nonce).update(response.subarray(16)).digest());
}

function connectProxy(originPort,mode,secure=false){
  const accept=socket=>{
    track(socket);
    let pending=Buffer.alloc(0);
    const nonce=randomBytes(8);
    const challenge=value=>socket.write("HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: "+value+
      "\r\nContent-Length: 0\r\nProxy-Connection: Keep-Alive\r\n\r\n");
    socket.on("error",()=>{});
    function input(chunk){
      pending=Buffer.concat([pending,chunk]);
      const end=pending.indexOf("\r\n\r\n");
      if(end<0){if(pending.length>16000)socket.destroy();return;}
      const head=pending.subarray(0,end).toString("latin1");
      const tunnelHost=/^CONNECT ([a-z0-9.-]+):443 HTTP\/1\.[01]/.exec(head)?.[1];
      const httpHost=/^(?:GET|HEAD) http:\/\/([a-z0-9.-]+)\/\S* HTTP\/1\.[01]/.exec(head)?.[1];
      const host=tunnelHost??httpHost;
      const auth=/^Proxy-Authorization: (.+)$/im.exec(head)?.[1]?.trim();
      pending=pending.subarray(end+4);
      if(!hostNames.includes(host)){socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");return;}
      if(mode==="basic"){
        if(auth!==basic){challenge('Basic realm="LCA fixture"');return;}
        report.basic++;
      }else{
        if(!auth?.startsWith("NTLM ")) {challenge("NTLM");return;}
        const packet=Buffer.from(auth.slice(5),"base64");
        if(packet.length<12 || packet.toString("ascii",0,7)!=="NTLMSSP"){socket.destroy();return;}
        const type=packet.readUInt32LE(8);
        if(type===1){report.ntlm.type1++;challenge("NTLM "+ntlmChallenge(nonce));return;}
        if(type!==3 || !proofPacket(packet,nonce)){report.ntlm.rejected=(report.ntlm.rejected??0)+1;challenge("NTLM");return;}
        report.ntlm.type3++;
      }
      if(httpHost){socket.end("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");return;}
      socket.removeListener("data",input);
      const tunnel=net.connect(originPort,"127.0.0.1",()=>{
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if(pending.length)tunnel.write(pending);
        socket.pipe(tunnel).pipe(socket);
      });
      track(tunnel);
      tunnel.on("error",()=>socket.destroy());
      socket.once("close",()=>tunnel.destroy());
    }
    socket.on("data",input);
  };
  return secure?tls.createServer(certificate(),accept):net.createServer(accept);
}

const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const until=async(predicate)=>{
  for(let i=0;i<120;i++){if(await predicate())return;await delay(100);}
  throw Error("Timed out waiting for fixture");
};

let origin,basicProxy,ntlmProxy,httpsProxy;
async function main(){
  if(process.platform!=="win32")throw Error("Windows Electron runner required");
  createCertificates();
  const skillArchive=execFileSync(path.join(root,".venv","Scripts","python.exe"),["-c",
    "import io,sys,zipfile; o=io.BytesIO(); z=zipfile.ZipFile(o,'w'); z.writestr('fixture/SKILL.md','---\\nname: proxy-fixture\\ndescription: Isolated skill proxy test\\n---\\nVerification only.\\n'); z.close(); sys.stdout.buffer.write(o.getvalue())"]);
  origin=serveOrigin(skillArchive);
  origin.on("connection",track);
  const targetPort=await listen(origin);
  basicProxy=connectProxy(targetPort,"basic");
  const proxyUrl="http://127.0.0.1:"+await listen(basicProxy);
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith("LCA_")&&!key.startsWith("GIT_CONFIG_")&&key!=="ELECTRON_RUN_AS_NODE"));
  Object.assign(env,{LCA_DATA_DIR:path.join(temporary,"agent"),LCA_DESKTOP_DATA_DIR:path.join(temporary,"desktop")});
  const launch=async()=>exe&&/-Portable\.exe$/i.test(exe)?launchPortable(path.resolve(exe),env):
    _electron.launch(exe?{executablePath:path.resolve(exe),env,timeout:60000}:
    {executablePath:require("../../desktop/node_modules/electron"),args:[path.join(root,"desktop")],env,timeout:60000});
  const configure=async(page,settings,action,key)=>page.evaluate(({settings,action,key})=>window.localAgent.saveNetworkSettings(settings,action,key),{settings,action,key});
  app=await launch();
  let page=await app.firstWindow();
  const config={mode:"custom",proxyUrl,auth:"basic",username,connectSeconds:3,idleSeconds:5,
    customCa:path.join(temporary,"ca.pem")};
  await configure(page,{...config,customCa:""},"set",password);
  assert.match((await page.evaluate(()=>window.localAgent.checkForUpdates())).error,/证书/i);
  report.checks.push("invalid_certificate_rejected");
  await configure(page,config,"set","wrong fixture password");
  assert.match((await page.evaluate(()=>window.localAgent.checkForUpdates())).error,/407/);
  report.checks.push("basic_407");
  await configure(page,config,"set",password);
  const settingsFile=path.join(env.LCA_DESKTOP_DATA_DIR,"network-settings.json");
  assert(!fs.readFileSync(settingsFile,"utf8").includes(password));
  assert.equal((await page.evaluate(()=>window.localAgent.getNetworkSettings())).passwordConfigured,true);
  const metadata=await page.evaluate(()=>window.localAgent.checkForUpdates());
  assert.equal(metadata.ok,true,JSON.stringify(metadata));
  assert.equal(metadata.latest_version,version);
  denyUpdateMetadata=true;
  let rejectDeadline;
  try{
    const denied=await Promise.race([
      page.evaluate(()=>window.localAgent.checkForUpdates()),
      new Promise((_resolve,reject)=>{rejectDeadline=setTimeout(()=>reject(Error("HTTP 403 handling did not return")),8000);}),
    ]);
    assert.equal(denied.ok,false);
    assert.match(denied.error,/HTTP 403/);
  }finally{clearTimeout(rejectDeadline);denyUpdateMetadata=false;}
  assert.equal((await page.evaluate(()=>window.localAgent.checkForUpdates())).ok,true);
  report.checks.push("http_403_incomplete_body_cancelled_without_crash");
  await app.close();app=null;
  app=await launch();
  page=await app.firstWindow();
  assert.equal((await page.evaluate(()=>window.localAgent.getNetworkSettings())).mode,"custom");
  await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1});});
  const download=()=>page.evaluate(()=>window.localAgent.downloadUpdate());
  const ready=await download();
  assert.equal(ready.sha256,digest(installBytes));
  assert(report.origins.some(([host,url])=>host==="release-assets.githubusercontent.com"&&url.endsWith("SHA256SUMS.txt")));
  assert(report.origins.some(([host,url])=>host==="release-assets.githubusercontent.com"&&url.endsWith(".exe")));
  report.checks.push("actual_updater_redirect_checksum_download","encrypted_settings_restart");
  wrongSum=true;
  await assert.rejects(download(),/SHA256/);
  assert.equal((await page.evaluate(()=>window.localAgent.getUpdateState())).state,"ERROR");
  report.checks.push("invalid_hash_blocked");
  wrongSum=false;waitDownload=true;downloadStarted=false;
  const transfer=download().then(()=>{throw Error("Cancellation unexpectedly succeeded");},error=>error);
  await until(()=>downloadStarted);
  await page.evaluate(()=>window.localAgent.cancelUpdateDownload());
  assert(transfer);
  await transfer;
  assert.equal((await page.evaluate(()=>window.localAgent.getUpdateState())).state,"CANCELLED");
  report.checks.push("download_cancelled");
  const runtime=await page.evaluate(()=>window.localAgent.checkOpenCodeUpdate());
  assert.equal(runtime.latest,runtimeVersion);
  await assert.rejects(()=>page.evaluate(()=>window.localAgent.installOpenCodeUpdate()),/SHA256/);
  assert.equal((await page.evaluate(()=>window.localAgent.checkOpenCodeUpdate())).current,runtime.current);
  await page.evaluate(()=>window.localAgent.installGitHubSkill("proxy-fixture","test/fixture","a".repeat(40),"global"));
  assert(report.origins.some(([host,url])=>host==="codeload.github.com"&&url.includes("/test/fixture/zip/")));
  report.checks.push("opencode_update_proxy_preserves_version_on_bad_hash","skills_archive_proxy");

  httpsProxy=connectProxy(targetPort,"basic",true);
  await configure(page,{...config,proxyUrl:"https://127.0.0.1:"+await listen(httpsProxy)},"set",password);
  assert.equal((await page.evaluate(()=>window.localAgent.checkForUpdates())).latest_version,version);
  report.checks.push("real_https_proxy");

  await configure(page,{...config,mode:"env",auth:"none",username:""},"clear");
  const envRoute=await app.evaluate(async ({app},proxy)=>{
    const path=process.getBuiltinModule("path");
    const entry=path.join(app.getAppPath(),"dist-electron","networkClient.js");
    const {NetworkClient}=process.getBuiltinModule("module").createRequire(entry)(entry);
    const previous=process.env.HTTPS_PROXY;
    process.env.HTTPS_PROXY=proxy;
    try{return await new NetworkClient(app.getPath("userData")).diagnose("models","https://proxy-test.lca.invalid/probe");}
    finally{if(previous===undefined)delete process.env.HTTPS_PROXY;else process.env.HTTPS_PROXY=previous;}
  },proxyUrl.replace("://","://"+encodeURIComponent(username)+":"+encodeURIComponent(password)+"@"));
  assert.equal(envRoute.source,"env");
  assert.equal(envRoute.status,200,JSON.stringify(envRoute));
  report.checks.push("real_environment_proxy");

  await configure(page,{...config,mode:"system"},"set",password);
  const windows=await app.evaluate(async ({app},proxy)=>{
    const path=process.getBuiltinModule("path");
    const entry=path.join(app.getAppPath(),"dist-electron","networkClient.js");
    const {NetworkClient,systemProxy}=process.getBuiltinModule("module").createRequire(entry)(entry);
    const {execFileSync}=process.getBuiltinModule("child_process");
    const random=process.getBuiltinModule("crypto").randomUUID();
    const key="HKCU\\Software\\LocalCodingAgentValidation\\"+random;
    const reg=path.join(process.env.SystemRoot,"System32","reg.exe");
    const call=(...args)=>execFileSync(reg,args,{windowsHide:true,stdio:"ignore"});
    try{
      call("add",key,"/v","ProxyEnable","/t","REG_DWORD","/d","1","/f");
      call("add",key,"/v","ProxyServer","/t","REG_SZ","/d",proxy,"/f");
      call("add",key,"/v","ProxyOverride","/t","REG_SZ","/d","*.excluded.test","/f");
      return await new NetworkClient(app.getPath("userData"),()=>systemProxy(key)).diagnose("updates","https://api.github.com/repos/yunfei00/local-coding-agent/releases/latest");
    }finally{call("delete",key,"/f");}
  },proxyUrl);
  assert.equal(windows.source,"system",JSON.stringify(windows));
  assert.equal(windows.status,200,JSON.stringify(windows));
  report.checks.push("actual_registry_manual_proxy");

  const probe=()=>app.evaluate(async ({app})=>{
    const path=process.getBuiltinModule("path");
    const entry=path.join(app.getAppPath(),"dist-electron","networkClient.js");
    const {NetworkClient}=process.getBuiltinModule("module").createRequire(entry)(entry);
    return new NetworkClient(app.getPath("userData")).diagnose("models","http://proxy-test.lca.invalid/probe");
  });
  await configure(page,{mode:"direct",connectSeconds:3},"clear");
  assert.equal((await probe()).status,0,"synthetic host must be unreachable without the proxy");
  ntlmProxy=connectProxy(targetPort,"ntlm");
  await configure(page,{mode:"custom",proxyUrl:"http://127.0.0.1:"+await listen(ntlmProxy),auth:"ntlm",
    username,domain:"FIXTURE",connectSeconds:5},"set",password);
  const ntlm=await probe();
  assert.equal(ntlm.status,200,JSON.stringify({ntlm,packets:report.ntlm}));
  assert(report.ntlm.type1>=1&&report.ntlm.type3>=1);
  report.checks.push("native_ntlm_challenge_response_verified");
  report.status="PASS";
}

main().catch(error=>{report.error=String(error.stack||error);process.exitCode=1;}).finally(async()=>{
  if(app?.process){
    const lifecycle=await closeOwnedApplication(app,app.process());
    if(lifecycle.forced&&report.status==="PASS"){
      report.status="FAIL";report.error="Electron did not close normally after proxy validation";process.exitCode=1;
    }
  }else if(app)await app.close().catch(()=>{});
  for(const socket of sockets)socket.destroy();
  for(const server of [origin,basicProxy,ntlmProxy,httpsProxy])if(server?.listening)await new Promise(resolve=>server.close(resolve));
  fs.rmSync(temporary,{recursive:true,force:true,maxRetries:2});
  fs.mkdirSync(path.join(root,"validation-reports"),{recursive:true});
  const artifact=exe?(/-Portable\.exe$/i.test(exe)?"portable":"setup"):"source";
  fs.writeFileSync(path.join(root,"validation-reports",`v240-network-${artifact}.json`),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report));
});
