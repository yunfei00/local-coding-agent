/* Electron + locked OpenCode + real image bytes. --mock substitutes provider responses only. */
const assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const fs=require("node:fs");
const path=require("node:path");
const http=require("node:http");
const os=require("node:os");
const {execFileSync}=require("node:child_process");
const {_electron}=require("../../../desktop/node_modules/playwright-core");
const {launchPortable}=require("./portable-electron.cjs");
const root=path.resolve(__dirname,"../../..");
const live=process.argv.includes("--live");
const large=process.argv.includes("--large");
const thin=process.argv.includes("--thin");
const compressed=process.argv.includes("--compressed");
const cpu=process.argv.includes("--cpu");
const processing=process.argv.includes("--processing");
const compatibility=process.argv.includes("--compatibility");
const converted=process.argv.includes("--converted");
assert(!converted || (live && !large && !compressed && !compatibility), "--converted requires a dedicated live run");
const sendPolicy=process.argv.includes("--policy");
const executable=process.argv.find(arg=>arg.startsWith("--exe="))?.slice(6);
const evidenceRoot=path.join(root,"validation-reports");
fs.mkdirSync(evidenceRoot,{recursive:true});
const reportDir=fs.mkdtempSync(path.join(evidenceRoot,"v230-vision-"));
const project=path.join(reportDir,"fixture");
fs.mkdirSync(project);
// Give OpenCode no adjacent user repository or unrelated fixtures to inspect.
execFileSync("git",["init","--quiet","--template="],{cwd:project,windowsHide:true});
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith("LCA_")&&!key.startsWith("GIT_CONFIG_")&&key!=="ELECTRON_RUN_AS_NODE"));
Object.assign(env,{LCA_DATA_DIR:path.join(reportDir,"agent"),LCA_DESKTOP_DATA_DIR:path.join(reportDir,"desktop"),
  LCA_PROVIDER:"ollama",LCA_OLLAMA_URL:"http://127.0.0.1:1"});
const py=(code,...args)=>execFileSync(path.join(root,".venv","Scripts","python.exe"),["-X","utf8","-c",code,...args],{cwd:root,env,encoding:"utf8"}).trim();
const images=(converted?["a.webp","b.bmp"]:["a.png","b.jpg"]).map(name=>path.join(project,name));
const codes=JSON.parse(py(`
import io, json, sys
from pathlib import Path
from PIL import Image
sys.path.insert(0,"scripts/validation")
from importlib import import_module
fixture=import_module("vision-preflight").fixture
result=[]
for filename, color, shape in zip(sys.argv[4:],["blue","red"],["rectangle","ellipse"]):
    code, pixels=fixture(color,shape)
    while code in result:
        code, pixels=fixture(color,shape)
    result.append(code)
    if sys.argv[3]:
        from random import Random
        picture=Image.new("RGB",(2300,1480),"white")
        picture.paste(Image.open(io.BytesIO(pixels)).convert("RGB").resize((1130,650)),(50,80))
        noise=Image.frombytes("RGB",(1100,1370),Random(29).randbytes(4521000))
        picture.paste(noise,(1200,70))
        picture.save(filename,quality=100,subsampling=0,compress_level=1)
    elif sys.argv[1]:
        from random import Random
        w,h=(9200,1350) if sys.argv[2] else (7680,4320)
        picture=Image.new("RGB",(w,h),"white")
        picture.paste(Image.open(io.BytesIO(pixels)).convert("RGB").resize((1920,1080) if sys.argv[2] else (3072,1728)),
                      (450,80) if sys.argv[2] else (800,750))
        noise=Image.frombytes("RGB",(1500,1200),Random(29).randbytes(5400000))
        picture.paste(noise,(w-1650,h-1250))
        picture.save(filename,quality=98)
    elif filename.endswith((".webp",".bmp")):
        Image.open(io.BytesIO(pixels)).convert("RGB").save(filename)
    elif filename.endswith(".jpg"):
        Image.open(io.BytesIO(pixels)).save(filename,format="JPEG",quality=97)
    else:
        Path(filename).write_bytes(pixels)
print(json.dumps(result))
`,large?"1":"",thin?"1":"",compressed?"1":"",...images));
const report={mode:live?"live":"mock",status:"FAIL",evidence:{},requests:[]};
const server=http.createServer((req,res)=>{
  let body="";
  req.on("data",data=>body+=data);
  req.on("end",()=>{
    let value;
    try{value=JSON.parse(body||"{}");}catch{return res.writeHead(400).end();}
    const model=value.model??"";
    if(req.url==="/api/show"){
      res.setHeader("Content-Type","application/json");
      return res.end(JSON.stringify(model==="unknown" ? {} : {capabilities:model==="vision" ? ["completion","vision"] : ["completion"]}));
    }
    if(req.url==="/api/tags" || req.url==="/v1/models"){
      res.setHeader("Content-Type","application/json");
      return res.end(JSON.stringify({models:["vision","text","unknown"].map(name=>({name,model:name})),data:[{id:"vision"},{id:"text"},{id:"unknown"}]}));
    }
    if(req.url!=="/v1/chat/completions")return res.writeHead(404).end();
    const content=value.messages.flatMap(m=>Array.isArray(m.content)?m.content:[]);
    const photo=content.filter(part=>part.type==="image_url").map(part=>part.image_url?.url);
    const request={model,images:photo.length,stream:value.stream===true,validPixels:photo.every(uri=>typeof uri==="string" &&
      (uri.startsWith("data:image/png;base64,iVBOR")||uri.startsWith("data:image/jpeg;base64,/9j/")))};
    if(large&&request.validPixels)request.imageHashes=photo.map(uri=>createHash("sha256").update(Buffer.from(uri.split(",")[1],"base64")).digest("hex"));
    report.requests.push(request);
    const last=[...value.messages].reverse().find(message=>message.role==="user")?.content;
    if(JSON.stringify(last).includes("ABORT_TEST") || JSON.stringify(last).includes("TIMEOUT_TEST"))return;
    if(JSON.stringify(last).includes("REJECT_TEST"))return res.writeHead(400,{"Content-Type":"application/json"}).end(JSON.stringify({error:{message:"unsupported image input"}}));
    const delta={role:"assistant",content:photo.length?"模拟视觉响应":"模拟文本响应"};
    const sse=(d,termination)=>"data: "+JSON.stringify({object:"chat.completion.chunk",id:"vision-acceptance",created:Date.now(),model,choices:[{index:0,delta:d,finish_reason:termination}]})+"\n\n";
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    res.write(sse(delta,null));
    setTimeout(()=>res.end(sse({},"stop")+"data: [DONE]\n\n"),120);
  });
});
let app,page;
function seed(port,hostname){
  return py(`
import json, sqlite3, sys
from pathlib import Path
from agent.core.model_catalog import validate_catalog
from agent.persistence.store import SQLiteStore
mock = bool(sys.argv[1])
if mock:
    base="http://"+sys.argv[3]+":"+sys.argv[1]
    connection={"connection_id":"fixture-ollama","provider_type":"ollama","display_name":"Vision fixture","base_url":base,"enabled":True,"credential_reference":None}
    profiles=[{"model_profile_id":m,"display_name":m,"model_id":m,"connection_id":connection["connection_id"]} for m in ("vision","text","unknown")]
else:
    base="http://127.0.0.1:11435"
    origin=Path(sys.argv[2])
    with sqlite3.connect(origin.as_uri()+"?mode=ro",uri=True) as db:
        original=json.loads(db.execute("select value from settings where key='models.catalog.v1'").fetchone()[0])
    profile=next(p for p in original["profiles"] if p["model_id"]=="gemma4:31b" and any(
        c["connection_id"]==p["connection_id"] and c["provider_type"]=="ollama" and c["enabled"] and
        c["base_url"].rstrip("/") in {base,"http://127.0.0.1:11434"} for c in original["connections"]))
    connection={**next(c for c in original["connections"] if c["connection_id"]==profile["connection_id"]),"base_url":base}
    profiles=[{**profile,"max_output_tokens":2048}]
store=SQLiteStore()
store.set_setting("models.catalog.v1",json.dumps(validate_catalog({"connections":[connection],"profiles":profiles})))
store.set_setting("chat.default_profile_id",profiles[0]["model_profile_id"])
store.set_setting("orchestration.config",json.dumps({"budget":
    {"request_seconds":8,"task_seconds":30} if mock else {"request_seconds":360,"task_seconds":540}}))
store.close()
print("profile:"+profiles[0]["model_profile_id"])
`,port||"",path.join(process.env.APPDATA,"local-coding-agent-desktop","local-coding-agent.sqlite3"),hostname);
}
async function checkProcessing(){
  const fixtures=["4k.png","5k.png","8k.png","long.png","texture.jpg","too-large.png"].map(name=>path.join(project,name));
  py(`
import sys
from PIL import Image
from random import Random
rng=Random(22)
noise=Image.frombytes("RGB",(2200,1500),rng.randbytes(9900000))
for filename,size in zip(sys.argv[1:],[(3840,2160),(5120,2880),(7680,4320),(750,20000),(4000,2200),(13000,5000)]):
    frame=Image.new("RGB",size,"white")
    frame.paste(noise.crop((0,0,min(2200,size[0]),1500)),(0,0))
    frame.save(filename,quality=100,compress_level=1)
`,...fixtures);
  const setFiles=files=>app.evaluate(({dialog},paths)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:paths});},files);
  const dimensions=[];
  const rssBefore=await app.evaluate(()=>process.memoryUsage().rss);
  for(const file of fixtures.slice(0,-1)){
    await setFiles([file]);
    const data=await page.evaluate(async()=>{
      const [image]=await window.localAgent.selectChatImages();
      return {width:image.width,height:image.height,size:image.bytes.length,source:image.source};
    });
    assert(data.width*data.height<=16000000);
    assert(data.width<=data.source.width && data.height<=data.source.height);
    assert(Math.abs(data.width/data.height-data.source.width/data.source.height)<0.005);
    assert(data.size<=3*1024*1024);
    dimensions.push(data);
  }
  assert(dimensions.some(image=>image.source.size>3*1024*1024 && image.size<image.source.size));
  assert(dimensions.some(image=>image.source.width===7680 && image.width<7680));
  await setFiles(Array(4).fill(fixtures[0]));
  const fitted=await page.evaluate(async()=>(await window.localAgent.selectChatImages()).map(image=>image.bytes.length));
  assert.equal(fitted.length,4);
  assert(dimensions[0].size*4>6*1024*1024);
  assert(fitted.reduce((sum,bytes)=>sum+bytes,0)<=6*1024*1024);
  await setFiles([fixtures.at(-1)]);
  await assert.rejects(()=>page.evaluate(()=>window.localAgent.selectChatImages()),/安全解码上限/);
  const rssAfter=await app.evaluate(()=>process.memoryUsage().rss);
  const pid=await app.evaluate(()=>process.pid);
  assert(Number.isSafeInteger(pid)&&pid>0);
  const peakWorkingSet=Number(execFileSync("powershell.exe",["-NoProfile","-NonInteractive","-Command",
    `(Get-Process -Id ${pid} -ErrorAction Stop).PeakWorkingSet64`],{encoding:"utf8",windowsHide:true}).trim());
  assert(peakWorkingSet>=rssAfter && peakWorkingSet<1536*1024*1024);
  report.evidence.processing={dimensions,fitted,rssBefore,rssAfter,peakWorkingSet};
  report.status="PASS";
}
async function until(fn,timeout=30000){
  for(const end=Date.now()+timeout;Date.now()<end;){
    const value=await fn();
    if(value)return value;
    await new Promise(resolve=>setTimeout(resolve,150));
  }
  throw Error("Timed out waiting for the vision acceptance condition");
}
async function checkCompatibility(){
  const fixtures=["portrait.png","alpha.webp","sample.bmp","damaged.jpg","animation.webp"].map(name=>path.join(project,name));
  py(`
from io import BytesIO
from pathlib import Path
from random import Random
import sys
from PIL import Image
source=Image.frombytes("RGB",(1700,1500),Random(28).randbytes(1700*1500*3))
orientation=Image.Exif()
orientation[274]=6
source.save(sys.argv[1],format="JPEG",quality=100,subsampling=0,exif=orientation)
with open(sys.argv[1],"ab") as image:
    image.write(b"controlled trailer")
assert Path(sys.argv[1]).stat().st_size>9_000_000
alpha=Image.new("RGBA",(36,24),(33,71,109,127))
alpha.save(sys.argv[2],lossless=True)
alpha.convert("RGB").save(sys.argv[3])
small=BytesIO()
alpha.convert("RGB").save(small,"JPEG")
Path(sys.argv[4]).write_bytes(small.getvalue()[:-8])
first=alpha.convert("RGB")
first.save(sys.argv[5],save_all=True,append_images=[Image.new("RGB",first.size,"red")],duration=50)
`,...fixtures);
  await app.evaluate(({dialog},files)=>{
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:files});
  },fixtures.slice(0,3));
  const images=await page.evaluate(async()=>{
    const selected=await window.localAgent.selectChatImages();
    return selected.map(({width,height,mime,name,source,bytes})=>({width,height,mime,name,source,size:bytes.length}));
  });
  assert.deepEqual(images.map(image=>[image.name,image.width,image.height,image.mime]),[
    ["portrait.jpg",1500,1700,"image/jpeg"],["alpha.png",36,24,"image/png"],["sample.png",36,24,"image/png"],
  ]);
  assert(images[0].source.size>9_000_000 && images[0].size<=3*1024*1024);
  for(const [file,message] of [[fixtures[3],/损坏/],[fixtures[4],/动态/]]){
    await app.evaluate(({dialog},filename)=>{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[filename]});
    },file);
    await assert.rejects(()=>page.evaluate(()=>window.localAgent.selectChatImages()),message);
  }
  assert.equal(report.requests.length,0);
  report.evidence.compatibility=images;
  report.status="PASS";
}
async function launch(){
  const flags=cpu?["--disable-gpu"]:[];
  app=executable && /-Portable\.exe$/i.test(executable)?await launchPortable(path.resolve(executable),env,flags):
    await _electron.launch(executable?{executablePath:path.resolve(executable),args:flags,env,timeout:60000}:
    {executablePath:require("../../../desktop/node_modules/electron"),args:[path.join(root,"desktop"),...flags],env,timeout:60000});
  page=await app.firstWindow();
  if(executable){
    const info=await app.evaluate(({app})=>({version:app.getVersion(),packaged:app.isPackaged,portable:Boolean(process.env.PORTABLE_EXECUTABLE_DIR)}));
    assert.equal(info.version,require("../../../desktop/package.json").version);
    assert.equal(info.packaged,true);
    if(/-Portable\.exe$/i.test(executable))assert.equal(info.portable,true);
    report.evidence.package=info;
  }
  await until(async()=> (await page.evaluate(()=>window.localAgent.getAgentStatus())).state==="ready");
  await page.evaluate(()=>{
    window.visionEvents=[];
    window.localAgent.onAgentEvent(event=>{
      if(["turn.started","turn.metrics","turn.delta","turn.completed","turn.failed","turn.cancelled"].includes(event.type))
        window.visionEvents.push({type:event.type,turn:event.turn_id,stats:event.payload?.execution_summary,
          ...(event.type==="turn.failed"?{error:String(event.payload?.message??"").slice(0,300)}:{})});
    });
  });
}
async function visionState(model,refresh=false){return page.evaluate(({model,refresh})=>window.localAgent.visionCapability(model,refresh),{model,refresh});}
async function paste(filename){
  await app.evaluate(({clipboard,nativeImage},file)=>clipboard.writeImage(nativeImage.createFromPath(file)),filename);
  await page.locator(".composer textarea").focus();
  await page.keyboard.press("Control+v");
}
async function send(text,expected){
  const count=await page.locator(".message.agent").count();
  const baseline=await page.evaluate(()=>window.visionEvents.length);
  if(text)await page.locator(".composer textarea").fill(text);
  await page.locator(".send-button").click();
  await until(async()=>{
    const terminal=await page.evaluate(start=>window.visionEvents.slice(start)
      .find(item=>["turn.completed","turn.failed","turn.cancelled"].includes(item.type)),baseline);
    if(terminal?.type==="turn.failed"||terminal?.type==="turn.cancelled")throw Error(terminal.error||terminal.type);
    return terminal && await page.locator(".message.agent").count()>count && !await page.locator(".stop-button").count();
  },live?560000:45000);
  const reply=await page.locator(".message.agent").last().innerText();
  expected(reply);
  const events=await page.evaluate(()=>window.visionEvents);
  const turn=events.findLast(item=>item.type==="turn.completed")?.turn;
  assert(turn,"No completed product turn");
  return events.filter(item=>item.turn===turn);
}
async function checkSendPolicy(origin,selected){
  const count=()=>app.evaluate(()=>globalThis.visionDialogCount);
  await app.evaluate(({dialog})=>{
    globalThis.visionDialogCount=0;
    dialog.showMessageBox=async()=>{globalThis.visionDialogCount++;return {response:0};};
  });
  const originSettings=async(mode,trustedOrigins)=>page.evaluate(settings=>window.localAgent.saveVisionSettings(settings),{mode,trustedOrigins});
  assert.equal((await page.evaluate(()=>window.localAgent.getVisionSettings())).mode,"allow");
  await send("Check visual input policy",reply=>assert(reply.includes("模拟视觉响应")));
  assert.equal(await count(),0);
  await originSettings("trusted",[origin]);
  await send("Recall the same image",reply=>assert(reply.includes("模拟视觉响应")));
  assert.equal(await count(),0);
  await originSettings("ask",[]);
  const requests=report.requests.length;
  await page.locator(".composer textarea").fill("Refuse this image upload");
  await page.locator(".send-button").click();
  await until(async()=>await count()===1);
  await page.getByText(/已取消图片发送/).first().waitFor();
  assert.equal(report.requests.length,requests);
  await originSettings("trusted",["http://127.0.0.1:1"]);
  await page.locator(".composer textarea").fill("Untrusted model origin");
  await page.locator(".send-button").click();
  await until(async()=>await count()===2);
  assert.equal(report.requests.length,requests);
  await app.close();app=null;
  await launch();
  assert.deepEqual(await page.evaluate(()=>window.localAgent.getVisionSettings()),{mode:"trusted",trustedOrigins:["http://127.0.0.1:1"]});
  assert.equal(await visionState(selected),"supported");
  report.evidence.I01=report.evidence.I02=report.evidence.I03=report.evidence.I04=true;
  report.status="PASS";
}
async function main(){
  if(process.platform!=="win32")throw new Error("Windows interactive runner required");
  let port;
  const hostname=sendPolicy ? Object.values(os.networkInterfaces()).flat().find(item=>item?.family==="IPv4"&&!item.internal)?.address : "127.0.0.1";
  if(!hostname||sendPolicy&&live)throw new Error("A controlled non-loopback IPv4 fixture is required for policy tests");
  if(!live){await new Promise(r=>server.listen(0,hostname,r));port=String(server.address().port);}
  const selected=seed(port,hostname);
  if(live)Object.assign(env,{LCA_OLLAMA_URL:"http://127.0.0.1:11435",LCA_OLLAMA_MODEL:"gemma4:31b"});
  else env.LCA_OLLAMA_URL=`http://${hostname}:${port}`;
  await launch();
  if(compatibility){await checkCompatibility();return;}
  if(processing){await checkProcessing();return;}
  await app.evaluate(({dialog},folder)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]});},project);
  const opened=await page.evaluate(model=>window.localAgent.openProject(model),selected);
  assert.equal(opened.canceled,false);
  await page.evaluate(async model=>{
    const info=await window.localAgent.getProject();
    if(!info.payload.active_thread)await window.localAgent.createThread(model,"Vision acceptance");
  },selected);
  await page.getByLabel("Chat model",{exact:true}).selectOption(selected);
  assert.equal(await visionState(selected,true),"supported");
  await page.getByText("支持图片识别",{exact:true}).waitFor();
  let drafts=page.getByRole("region",{name:"待发送图片"});
  if(large||compressed||converted){
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},images[0]);
    await page.getByRole("button",{name:"添加图片"}).click();
  }else await paste(images[0]);
  await drafts.getByRole("img",{name:/\.(png|jpg)$/i}).waitFor();
  const firstThumb=drafts.getByRole("button",{name:/^放大 /}).first();
  await firstThumb.click();
  await page.getByRole("dialog").locator("img").waitFor();
  await page.getByRole("button",{name:"Close dialog"}).click();
  await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},images[1]);
  await page.getByRole("button",{name:"添加图片"}).click();
  await until(async()=>await drafts.getByRole("img").count()===2);
  if(sendPolicy){await checkSendPolicy(`http://${hostname}:${port}`,selected);return;}
  if(!live&&!large){
    assert.equal(await visionState("profile:text",true),"unsupported");
    assert.equal(await visionState("profile:unknown",true),"unknown");
    for(const model of ["profile:text","profile:unknown"]){
      await page.getByLabel("Chat model",{exact:true}).selectOption(model);
      await page.locator(".composer textarea").fill("blocked fixture");
      await until(async()=>await page.locator(".send-button").isDisabled());
      const result=await page.evaluate(async (model)=>{
        const data=await window.localAgent.getProject();
        const thread=data.payload.active_thread || (await window.localAgent.createThread(model,"blocked fixture")).payload.thread;
        const file=await window.localAgent.selectChatImages();
        try{await window.localAgent.startTurn(thread.id,"blocked fixture",model,true,undefined,undefined,file);return false;}
        catch{return true;}
      },model);
      assert(result);
      assert.equal(report.requests.length,0);
      assert.equal(await drafts.getByRole("img").count(),2);
    }
    await page.getByLabel("Chat model",{exact:true}).selectOption(selected);
    await drafts.getByRole("button",{name:"移除 b.jpg"}).click();
    const encoded=fs.readFileSync(images[1]).toString("base64");
    await page.locator(".composer").evaluate((form,b64)=>{
      const transfer=new DataTransfer();
      transfer.items.add(new File([Uint8Array.from(atob(b64),value=>value.charCodeAt(0))],"dragged.jpg",{type:"image/jpeg"}));
      form.dispatchEvent(new DragEvent("drop",{dataTransfer:transfer,bubbles:true,cancelable:true}));
    },encoded);
    await until(async()=>await drafts.getByRole("img").count()===2);
    await assert.rejects(()=>page.evaluate(()=>window.localAgent.validateChatImages([{name:"fake.png",bytes:new Uint8Array([1,2,3])}])));
    report.evidence.V01=report.evidence.V02=report.evidence.V03=true;
  }
  const first=await send("List each image's four-digit code, color, and shape in input order. Do not call tools.",reply=>{
    if(live){
      const lower=reply.toLowerCase();
      assert(lower.indexOf(codes[0])>=0 && lower.indexOf(codes[1])>lower.indexOf(codes[0]),reply);
      assert(/blue/.test(lower)&&/red/.test(lower)&&/rectangle/.test(lower)&&/ellipse|oval/.test(lower),reply);
      report.evidence.live_reply=reply;
    }else assert(reply.includes("模拟视觉响应"));
  });
  assert(first.some(item=>(item.stats?.image_requests??0)>0));
  assert(first.some(item=>item.type==="turn.delta"),"No streamed product response");
  assert.equal(await page.locator(".message.user .chat-image-list img").count(),2);
  const second=await send("Repeat only the digits from the first image that I sent. Do not use tools.",reply=>{
    if(live)assert(reply.includes(codes[0]),reply);
    else assert(reply.includes("模拟视觉响应"));
  });
  assert(second.some(item=>(item.stats?.image_requests??0)>0));
  if(live){
    report.evidence.model="gemma4:31b";
    report.evidence.endpoint="http://127.0.0.1:11435";
    report.evidence.image_requests=[first,second].map(turn=>Math.max(...turn.map(item=>item.stats?.image_requests??0)));
    report.evidence.stream_events=[first,second].map(turn=>turn.filter(item=>item.type==="turn.delta").length);
    report.evidence.V04=true;
  }else{
    assert.deepEqual(report.requests.slice(-2).map(request=>[request.model,request.images,request.validPixels,request.stream]),
      [["vision",2,true,true],["vision",2,true,true]]);
  }
  if(!live&&large){
    const exact=await page.evaluate(async()=>{
      const project=await window.localAgent.getProject();
      const thread=await window.localAgent.getThread(project.payload.active_thread.id);
      return thread.payload.messages.find(message=>message.attachments?.length).attachments.map(image=>image.sha256);
    });
    assert.deepEqual(report.requests.slice(-2).map(request=>request.imageHashes),[exact,exact]);
    report.evidence.largeTurns=true;
    report.status="PASS";
    return;
  }
  const thread=(await page.evaluate(()=>window.localAgent.getProject())).payload.active_thread.id;
  await app.close();app=null;
  await launch();
  drafts=page.getByRole("region",{name:"待发送图片"});
  await until(async()=>await page.locator(".message.user .chat-image-list img").count()===2);
  const historical=(await page.evaluate(thread=>window.localAgent.getThread(thread),thread)).payload.messages.find(message=>message.attachments?.length).attachments;
  assert.equal(historical.length,2);
  if(converted){
    assert.deepEqual(historical.map(image=>[image.name,image.mime]),[["a.png","image/png"],["b.png","image/png"]]);
    report.evidence.convertedFormats=["WebP","BMP"];
  }
  if(live&&(large||compressed)){
    if(large)assert(historical.every(image=>image.width<(thin?9200:7680)&&image.height<(thin?1350:4320)));
    const originals=images.map(file=>fs.statSync(file).size);
    assert(historical.every((image,index)=>image.size<=3*1024*1024&&image.size<originals[index]));
    assert(historical.reduce((sum,image)=>sum+image.size,0)<=6*1024*1024);
    report.evidence.I11={source:originals,sourceDimensions:compressed?[2300,1480]:thin?[9200,1350]:[7680,4320],
      processed:historical.map(image=>({width:image.width,height:image.height,size:image.size,mime:image.mime}))};
  }
  if(!live){
    await page.getByLabel("Chat model",{exact:true}).selectOption("profile:text");
    const count=report.requests.length;
    await page.locator(".composer textarea").fill("Do not resend historical images.");
    await page.locator(".send-button").click();
    await page.getByText(/绑定到原模型/).first().waitFor();
    assert.equal(report.requests.length,count);
    await assert.rejects(()=>page.evaluate(id=>window.localAgent.chatHistoryImage("wrong-thread",id),historical[0].id));
    await page.getByLabel("Chat model",{exact:true}).selectOption(selected);
    for(const scenario of ["REJECT_TEST","ABORT_TEST","TIMEOUT_TEST"]){
      if(scenario==="TIMEOUT_TEST"){
        await page.evaluate(()=>window.localAgent.saveExecutionSettings({
          mode:"unlimited",firstResponseSeconds:5,idleSeconds:5,
        }));
      }
      await paste(images[0]);
      await until(async()=>await drafts.getByRole("img").count()===1);
      await page.locator(".composer textarea").fill(scenario);
      const previous=report.requests.length;
      await page.locator(".send-button").click();
      await until(()=>report.requests.length>previous);
      if(scenario==="ABORT_TEST")await page.locator(".stop-button").click();
      const expected=scenario==="ABORT_TEST"?"turn.cancelled":"turn.failed";
      await until(async()=>await page.evaluate(expected=>{
        const latest=window.visionEvents.findLast(item=>item.type==="turn.started");
        return window.visionEvents.some(item=>item.turn===latest?.turn&&item.type===expected);
      },expected),45000);
      await until(async()=>await drafts.getByRole("img").count()===1);
      assert.equal(await page.locator(".composer textarea").inputValue(),scenario);
      await page.getByRole("button",{name:"清除所有图片"}).click();
    }
    const oldProject=(await page.evaluate(()=>window.localAgent.getProject())).payload.project.id;
    await page.evaluate(({thread,project})=>window.localAgent.deleteThread(thread,project),{thread,project:oldProject});
    assert(!fs.existsSync(path.join(env.LCA_DATA_DIR,"message-images",historical[0].id)));
    assert.equal(fs.existsSync(images[0]),true);
    await page.evaluate(()=>window.localAgent.createThread("profile:text","Plain text regression"));
    await page.getByLabel("Chat model",{exact:true}).selectOption("profile:text");
    await app.evaluate(({clipboard})=>clipboard.writeText("ordinary pasted text"));
    await page.locator(".composer textarea").fill("");
    await page.locator(".composer textarea").focus();
    await page.keyboard.press("Control+v");
    assert.equal(await page.locator(".composer textarea").inputValue(),"ordinary pasted text");
    await send("",reply=>assert(reply.includes("模拟文本响应")));
    assert.equal(report.requests.at(-1).images,0);
    report.evidence.V07=true;
  }
  report.evidence.V05=true;
  if(!live)report.evidence.V06=true;
  report.status="PASS";
}
main().catch(error=>{report.error=String(error.stack||error);process.exitCode=1;}).finally(async()=>{
  if(app)await app.close().catch(()=>{});
  server.closeAllConnections();
  if(server.listening)await new Promise(r=>server.close(r));
  fs.writeFileSync(path.join(reportDir,"report.json"),JSON.stringify(report,null,2));
  console.log(JSON.stringify({...report,dir:reportDir}));
});
