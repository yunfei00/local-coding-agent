import {createHash} from "node:crypto";
import {createServer} from "node:http";
import {expect,test} from "vitest";
import {checkImageDimensions,confirmVisionSend,fittedImageSize,imageDataUri,pngHeader,ollamaVision,parseVisionSettings,resolveVisionInput} from "./visionInput";
import {startCompatibleGateway} from "./localModelGateway";

test("Ollama vision uses explicit exact-model metadata and treats offline/incomplete responses as unknown",async()=>{
  const seen:string[]=[];
  const server=createServer(async(req,res)=>{
    let body="";
    for await(const part of req)body+=part;
    const {model}=JSON.parse(body);
    seen.push(model);
    expect(req.url).toBe("/api/show");
    res.end(JSON.stringify(model==="explicit" ? {capabilities:["completion","vision"]} :
      model==="text" ? {capabilities:["completion"]} : {capabilities:["embedding"]}));
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const url="http://127.0.0.1:"+(server.address() as {port:number}).port+"/v1";
  try{
    for(const [model,state] of [["explicit","supported"],["text","unsupported"],["qwen-vl","unknown"]]) {
      expect(await ollamaVision(url,model)).toBe(state);
    }
    expect(seen).toEqual(["explicit","text","qwen-vl"]);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
  expect(await ollamaVision(url,"explicit")).toBe("unknown");
});

test("explicit vision declaration enables manual execution without trusting failed or unavailable probes",async()=>{
  let calls=0;
  const failed=async()=>{calls++;return "unsupported" as const;};
  expect(await resolveVisionInput(true,failed)).toBe("supported");
  expect(calls).toBe(0);
  expect(await resolveVisionInput(undefined,failed)).toBe("unsupported");
  expect(await resolveVisionInput(false,async()=>"supported")).toBe("supported");
  expect(await resolveVisionInput(undefined,async()=>{throw new Error("fixture unavailable");})).toBe("unknown");
  expect(await resolveVisionInput(false,async()=>"unknown")).toBe("unknown");
});

test("images allow only bounded PNG and JPEG data URIs and check decoded dimensions",()=>{
  expect(imageDataUri("https://127.0.0.1/fixture.png")).toBeUndefined();
  expect(imageDataUri("data:image/svg+xml;base64,eA==")).toBeUndefined();
  expect(imageDataUri("data:image/jpeg;base64,eA==")?.bytes).toBe(1);
  expect(()=>checkImageDimensions(4096,4096)).toThrow(/像素/);
  expect(()=>pngHeader(Buffer.from("broken"))).toThrow(/PNG/);
});

test("8K and tall images fit without changing aspect ratio or enlarging small images",()=>{
  const size=fittedImageSize(7680,4320);
  expect(size.width*size.height).toBeLessThanOrEqual(16_000_000);
  expect(size.width/size.height).toBeCloseTo(7680/4320,2);
  expect(fittedImageSize(1000,20000)).toEqual({width:409,height:8192});
  expect(fittedImageSize(220,120)).toEqual({width:220,height:120});
});

test("image send rules distinguish exact scheme and port and reject credentials",()=>{
  const target=new URL("https://model.example:8443/v1");
  expect(confirmVisionSend(parseVisionSettings({mode:"allow",trustedOrigins:[]}),target)).toBe(false);
  expect(confirmVisionSend(parseVisionSettings({mode:"ask",trustedOrigins:[]}),target)).toBe(true);
  const settings=parseVisionSettings({mode:"trusted",trustedOrigins:["https://model.example:8443/"]});
  expect(confirmVisionSend(settings,target)).toBe(false);
  expect(confirmVisionSend(settings,new URL("https://model.example/v1"))).toBe(true);
  expect(()=>parseVisionSettings({mode:"trusted",trustedOrigins:["https://user:secret@model.example"]})).toThrow();
});

test("gateway never forwards unapproved images, remote URLs or absent required pixels",async()=>{
  const targets=[{vision:undefined,image:"data:image/png;base64,aW1hZ2U=",status:403},
    {vision:{minImages:1},image:"https://invalid.example/image.png",status:400},
    {vision:{minImages:1},image:undefined,status:400}];
  for(const value of targets){
    const gateway=await startCompatibleGateway("fixture",{baseUrl:"http://127.0.0.1:1/v1"},{requests:1,durationMs:10000,inputBytes:100000,maxOutput:128,vision:value.vision});
    try{
      const content=value.image?[{type:"image_url",image_url:{url:value.image}}]:"pure text";
      const result=await fetch(`http://127.0.0.1:${gateway.port}/v1/chat/completions`,{method:"POST",
        headers:{authorization:"Bearer "+gateway.token,"content-type":"application/json"},
        body:JSON.stringify({model:"fixture",messages:[{role:"user",content}]})});
      expect(result.status).toBe(value.status);
      expect(gateway.usage().upstreamRequests).toBe(0);
    }finally{await gateway.close();}
  }
});

test("gateway restores authorized images in order and rejects invalid recovery",async()=>{
  const first="data:image/png;base64,YQ==",second="data:image/png;base64,Yg==";
  const prompt="Describe the images";
  const ref=(uri:string)=>({sha256:createHash("sha256").update(Buffer.from(uri.split(",")[1],"base64")).digest("hex"),mime:"image/png",load:async()=>uri});
  for(const mode of ["restore","complete","denied","corrupt","wrong-prompt"]){
    let forwarded:any;
    const samples:string[]=[];
    const required=[ref(first),ref(second)];
    if(mode==="corrupt")required[0].load=async()=>second;
    const gateway=await startCompatibleGateway("fixture",{baseUrl:"http://127.0.0.1:1/v1"},{
      requests:1,durationMs:10000,inputBytes:100000,maxOutput:128,
      onContext:sample=>samples.push(sample.source),
      vision:{minImages:2,authorize:async()=>mode!=="denied",recovery:{prompt:()=>prompt,current:true,required}},
      request:async(_url,init)=>{forwarded=JSON.parse(String(init?.body));return new Response('data: '+JSON.stringify({choices:[{delta:{content:"ok"},finish_reason:"stop"}],usage:{prompt_tokens:20,completion_tokens:1,total_tokens:21}})+'\n\ndata: [DONE]\n\n',{headers:{"content-type":"text/event-stream"}});}
    });
    try{
      const parts=[{type:"text",text:mode==="wrong-prompt"?"Other request":prompt},...(mode==="complete"?[first,second]:[second]).map(url=>({type:"image_url",image_url:{url}}))];
      const result=await fetch(`http://127.0.0.1:${gateway.port}/v1/chat/completions`,{method:"POST",headers:{authorization:"Bearer "+gateway.token,"content-type":"application/json"},body:JSON.stringify({model:"fixture",messages:[{role:"user",content:parts}]})});
      await result.text();
      if(mode==="restore"||mode==="complete"){
        expect(result.status).toBe(200);
        expect(forwarded.messages[0].content.filter((part:any)=>part.type==="image_url").map((part:any)=>part.image_url.url)).toEqual([first,second]);
        expect(samples).toContain("provider");
      }else{
        expect(result.status).toBe(mode==="denied"?403:400);
        expect(gateway.usage().upstreamRequests).toBe(0);
      }
    }finally{await gateway.close();}
  }
});
