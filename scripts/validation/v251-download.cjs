/* Real Chromium download and production file verification. No model is called. */
const assert=require("node:assert/strict");
const crypto=require("node:crypto");
const fs=require("node:fs");
const http=require("node:http");
const path=require("node:path");
const {once}=require("node:events");
const {Readable}=require("node:stream");
const {setTimeout:wait}=require("node:timers/promises");
const {_electron}=require("../../desktop/node_modules/playwright-core");
const {closeOwnedApplication}=require("./live_gui_guard.cjs");

const root=path.resolve(__dirname,"../..");
const reports=path.join(root,"validation-reports");
fs.mkdirSync(reports,{recursive:true});
const data=fs.mkdtempSync(path.join(reports,"v251-download-"));
const file=path.join(data,"candidate.partial");
const large=process.argv.includes("--large");
const size=large?1024**3+17:20*1024**2+17;
const block=Buffer.alloc(1024**2,0x51);
const hash=crypto.createHash("sha256");
for(let offset=0;offset<size;offset+=block.length)hash.update(block.subarray(0,Math.min(block.length,size-offset)));
const digest=hash.digest("hex");
let count=0,cancelledStreams=0;
const site=http.createServer((req,res)=>{
  if(req.url==="/"){
    res.setHeader("Content-Type","text/html; charset=utf-8");
    return res.end('<button id="download" data-download-url="/file" onclick="location.href=this.dataset.downloadUrl">Download</button>');
  }
  if(req.url!=="/file")return res.writeHead(404).end();
  count++;
  res.writeHead(200,{"Content-Type":"application/octet-stream","Content-Length":size,"Content-Disposition":"attachment; filename=fixture.bin",
    "ETag":'"'+digest+'"'});
  const slow=count>1||large;
  async function* blocks(){
    for(let offset=0;offset<size&&!res.destroyed;offset+=block.length){
      if(slow&&offset%block.length===0)await wait(52);
      yield block.subarray(0,Math.min(block.length,size-offset));
    }
  }
  const source=Readable.from(blocks());
  res.on("close",()=>{if(!res.writableFinished)cancelledStreams++;source.destroy();});
  source.pipe(res);
});
const report={status:"FAIL",checks:[],size,digest,modelRequests:0};
let application;

async function run(){
  site.listen(0,"127.0.0.1");await once(site,"listening");
  const origin="http://127.0.0.1:"+site.address().port;
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith("LCA_")&&key!=="ELECTRON_RUN_AS_NODE"));
  Object.assign(env,{LCA_DATA_DIR:path.join(data,"agent"),LCA_DESKTOP_DATA_DIR:path.join(data,"desktop"),LCA_PROVIDER:"ollama",
    LCA_OLLAMA_URL:"http://127.0.0.1:1"});
  application=await _electron.launch({executablePath:require("../../desktop/node_modules/electron"),args:[path.join(root,"desktop"),"--disable-gpu"],env});
  const result=await application.evaluate(async({app},{origin,file,digest,size})=>{
    const path=process.getBuiltinModule("node:path");
    const load=process.getBuiltinModule("node:module").createRequire(path.join(app.getAppPath(),"package.json"));
    const {ManagedWebsite}=load(path.join(app.getAppPath(),"dist-electron","managedWebsite.js"));
    const {verifyArtifact}=load(path.join(app.getAppPath(),"dist-electron","websiteWorkflow.js"));
    const baseline=process.memoryUsage().rss;
    let peak=baseline,bytes=0;
    const sample=setInterval(()=>{peak=Math.max(peak,process.memoryUsage().rss);},100);
    const controller=new AbortController();
    const browser=new ManagedWebsite(origin,false,controller.signal,true);
    const start=Date.now();
    try{
      await browser.open("/");
      await browser.download("#download",file,{idleMs:15_000,progress:read=>{bytes=Math.max(bytes,read);}});
      const downloadMs=Date.now()-start;
      await verifyArtifact(file,digest,controller.signal);
      let badHashRejected=false;
      try{await verifyArtifact(file,"0".repeat(64),controller.signal);}catch{badHashRejected=true;}
      const cancel=new AbortController();
      const second=new ManagedWebsite(origin,false,cancel.signal,true);
      let cancelled=false;
      try{
        await second.open("/");
        await second.download("#download",file+".cancelled",{idleMs:15_000,progress:received=>{if(received>=1024**2)cancel.abort();}});
      }catch{cancelled=cancel.signal.aborted;}
      finally{await second.close();}
      return {downloadMs,bytes,peakDelta:peak-baseline,badHashRejected,cancelled};
    }finally{clearInterval(sample);await browser.close();}
  },{origin,file,digest,size});
  assert.equal(fs.statSync(file).size,size);
  assert(result.bytes>0);
  assert(result.badHashRejected&&result.cancelled);
  assert(result.peakDelta<300*1024**2);
  if(large)assert(result.downloadMs>45_000);
  assert.equal(count,2);
  assert.equal(cancelledStreams,1);
  assert(!fs.existsSync(file+".cancelled"));
  report.checks.push("chromium_button","streaming_sha256","corrupt_digest_rejected","cancelled_download_has_no_complete_file","bounded_main_rss");
  report.measurements=result;
  report.status="PASS";
}

run().catch(error=>{report.error=String(error.stack||error).slice(0,1500);process.exitCode=1;}).finally(async()=>{
  if(application&&(await closeOwnedApplication(application,application.process())).forced){report.status="FAIL";process.exitCode=1;}
  site.closeAllConnections();if(site.listening)await new Promise(resolve=>site.close(resolve));
  if(report.status==="PASS")fs.rmSync(file,{force:true});
  fs.writeFileSync(path.join(data,"report.json"),JSON.stringify(report,null,2));
  console.log(JSON.stringify({...report,dir:data}));
});
