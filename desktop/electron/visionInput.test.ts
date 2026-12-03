import {createServer} from "node:http";
import {expect,test} from "vitest";
import {checkImageDimensions,imageDataUri,imageHeader,ollamaVision} from "./visionInput";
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

test("images allow only bounded PNG and JPEG data URIs and check decoded dimensions",()=>{
  expect(imageDataUri("https://127.0.0.1/fixture.png")).toBeUndefined();
  expect(imageDataUri("data:image/svg+xml;base64,eA==")).toBeUndefined();
  expect(imageDataUri("data:image/jpeg;base64,eA==")?.bytes).toBe(1);
  expect(()=>checkImageDimensions(4096,4096)).toThrow(/像素/);
  expect(()=>imageHeader(Buffer.from("broken"))).toThrow(/PNG/);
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
