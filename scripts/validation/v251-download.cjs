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
const resume=process.argv.includes("--resume");
const size=large?1024**3+17:20*1024**2+17;
const block=Buffer.alloc(1024**2,0x51);
const hash=crypto.createHash("sha256");
for(let offset=0;offset<size;offset+=block.length)hash.update(block.subarray(0,Math.min(block.length,size-offset)));
const digest=hash.digest("hex");
let count=0,cancelledStreams=0,rangeOffset=0;
const site=http.createServer((req,res)=>{
  if(req.url==="/"){
    res.setHeader("Content-Type","text/html; charset=utf-8");
    return res.end('<button id="download" data-download-url="/file" onclick="location.href=this.dataset.downloadUrl">Download</button>');
  }
  if(req.url!=="/file")return res.writeHead(404).end();
  count++;
  const range=/^bytes=(\d+)-$/.exec(req.headers.range??"");
  const start=range?Number(range[1]):0;
  const headers={"Content-Type":"application/octet-stream","Content-Length":size-start,"Content-Disposition":"attachment; filename=fixture.bin",
    "ETag":'"'+digest+'"',"Accept-Ranges":"bytes"};
  if(range){
    assert(start>0&&start<size);
    rangeOffset=start;
    headers["Content-Range"]=`bytes ${start}-${size-1}/${size}`;
  }
  res.writeHead(range?206:200,headers);
  if(resume&&count===1){
    res.write(block);
    res.write(block);
    setTimeout(()=>res.destroy(),200);
    return;
  }
  const slow=count>1||large;
  async function* blocks(){
    for(let offset=start;offset<size&&!res.destroyed;offset+=block.length){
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
    const {analyzeArtifact,verifyArtifact}=load(path.join(app.getAppPath(),"dist-electron","websiteWorkflow.js"));
    const fs=process.getBuiltinModule("node:fs/promises");
    const crypto=process.getBuiltinModule("node:crypto");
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
      const textFile=file+".text";
      const text=Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from("中文记录\n".repeat(8000)+"LAST_SECTION_MARKER","utf16le")]);
      const reports=[];
      let textReport;
      try{
        await fs.writeFile(textFile,text,{flag:"wx"});
        textReport=await verifyArtifact(textFile,crypto.createHash("sha256").update(text).digest("hex"),controller.signal,
          (handle,length)=>analyzeArtifact(handle,length,"fixture metadata",controller.signal,()=>false,async prompt=>{
            if(prompt.startsWith("fixture metadata\n请汇总"))return prompt.includes("LAST_SECTION_MARKER")?"LAST_SECTION_MARKER":"";
            reports.push(Buffer.byteLength(prompt));
            return prompt.includes("LAST_SECTION_MARKER")?"LAST_SECTION_MARKER":"已读片段";
          }));
      }finally{await fs.rm(textFile,{force:true});}
      return {downloadMs,bytes,peakDelta:peak-baseline,badHashRejected,cancelled,textBytes:text.byteLength,reports,textReport};
    }finally{clearInterval(sample);await browser.close();}
  },{origin,file,digest,size});
  assert.equal(fs.statSync(file).size,size);
  assert(result.bytes>0);
  assert(result.badHashRejected&&result.cancelled);
  assert(result.textBytes>60_000&&result.reports.length>1&&result.reports.every(bytes=>bytes<=65_536));
  assert.equal(result.textReport,"LAST_SECTION_MARKER");
  assert(result.peakDelta<300*1024**2);
  if(large)assert(result.downloadMs>45_000);
  assert.equal(count,resume?3:2);
  if(resume){
    assert(rangeOffset>0);
    report.checks.push("actual_partial_download_resumed_from_nonzero_http_range");
    report.rangeOffset=rangeOffset;
  }
  assert.equal(cancelledStreams,1);
  assert(!fs.existsSync(file+".cancelled"));
  report.checks.push("chromium_button","streaming_sha256","corrupt_digest_rejected","cancelled_download_has_no_complete_file","bounded_main_rss","large_utf16_chunking_preserves_final_marker");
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
