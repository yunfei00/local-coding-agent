import {createServer,type ServerResponse} from "node:http";
import {setTimeout as wait} from "node:timers/promises";
import {expect,it,vi} from "vitest";
import {startCompatibleGateway} from "./localModelGateway";
import {startOpenCodeModel,modelRequestByteLimit,type ModelCatalog} from "./openCodeConfig";

const model="loopback-unlimited-fixture";
async function listen(handler:(response:ServerResponse)=>void){
  const server=createServer((request,response)=>{request.resume();request.once("end",()=>handler(response));});
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  return {url:`http://127.0.0.1:${(server.address() as {port:number}).port}`,
    close:()=>new Promise<void>(resolve=>{server.close(()=>resolve());server.closeAllConnections();})};
}
const send=(gateway:{port:number;token:string},content="fixture")=>fetch(`http://127.0.0.1:${gateway.port}/v1/chat/completions`,{
  method:"POST",headers:{Authorization:"Bearer "+gateway.token},body:JSON.stringify({model,stream:true,messages:[{role:"user",content}]}),
});
const chunk=(delta:unknown)=>"data: "+JSON.stringify({choices:[{delta}]})+"\n\n";

it.each([false,true])("honors configured foreground calls beyond 32, including JSON usage (custom=%s)",async customBudget=>{
  const catalog:ModelCatalog={
    connections:[{connection_id:"fixture",display_name:"Fixture",provider_type:"openai_compatible",
      base_url:"http://127.0.0.1:1/v1",credential_reference:null,enabled:true}],
    profiles:[{model_profile_id:"fixture",connection_id:"fixture",model_id:model,display_name:model,max_output_tokens:128}],
  };
  const reserve=vi.fn(async()=>{});
  const reply=JSON.stringify({choices:[{message:{content:"ok"},finish_reason:"stop"}],
    usage:{prompt_tokens:10,completion_tokens:2,total_tokens:12}});
  const gateway=await startOpenCodeModel(catalog,{budget:{api_calls:34,global_api_calls:40,api_tokens:50000,
    global_api_tokens:50000}},{},"fixture",{api_calls:7},reserve,[],undefined,undefined,
    async()=>new Response(reply,{headers:{"content-type":"application/json"}}),undefined,{foreground:true,customBudget});
  try{
    const config=JSON.parse(gateway.configContent).providers.fixture.settings;
    const endpoint={port:Number(new URL(config.baseURL).port),token:config.apiKey};
    for(let i=1;i<=33;i++)expect(await (await send(endpoint,"turn "+i)).text()).toBe(reply);
    expect((await send(endpoint,"exhausted")).status).toBe(403);
    expect(gateway.usage().interruption?.status).toBe(429);
    expect(gateway.usage().actualUsage).toEqual({requests:33,input:330,output:66,total:396});
    expect(reserve).toHaveBeenCalledTimes(33);
  }finally{await gateway.close();}
});

it("keeps provider-default thinking unless a compatible profile explicitly configures it",async()=>{
  const observed:unknown[]=[];
  for(const setting of [undefined,"auto","on","off"] as const){
    const catalog:ModelCatalog={
      connections:[{connection_id:"local",display_name:"Fixture",provider_type:"ollama",
        base_url:"http://127.0.0.1:1",credential_reference:null,enabled:true}],
      profiles:[{model_profile_id:"local",connection_id:"local",model_id:model,display_name:model,
        max_output_tokens:4096,ollama_thinking:setting}],
    };
    const gateway=await startOpenCodeModel(catalog,{},{},"local",undefined,undefined,[],undefined,undefined,
      async(_url,request)=>{
        const body=JSON.parse(String(request?.body));
        observed.push([body.reasoning_effort,body.max_tokens]);
        return new Response("{}");
      },{reserve:async()=>{}});
    try{
      const config=JSON.parse(gateway.configContent).providers.local.settings;
      const response=await send({port:Number(new URL(config.baseURL).port),token:config.apiKey});
      expect(response.ok).toBe(true);
      await response.text();
    }finally{await gateway.close();}
  }
  expect(observed).toEqual([[undefined,4096],[undefined,4096],["high",4096],["none",4096]]);
});

it("preserves online caps by default and still records every explicitly unmetered request",async()=>{
  const catalog:ModelCatalog={
    connections:[{connection_id:"fixture",display_name:"Fixture",provider_type:"openai_compatible",
      base_url:"https://provider.example.invalid/v1",credential_reference:null,enabled:true}],
    profiles:[{model_profile_id:"fixture",connection_id:"fixture",model_id:model,display_name:model,max_output_tokens:128}],
  };
  for(const unmetered of [false,true]){
    const reserve=vi.fn(async()=>{});
    const gateway=await startOpenCodeModel(catalog,{budget:{api_calls:1,global_api_calls:1,global_api_tokens:5000,api_tokens:5000}},
      {},"fixture",undefined,reserve,[],undefined,undefined,async()=>new Response("{}"),undefined,{unlimitedOnline:unmetered});
    try{
      const config=JSON.parse(gateway.configContent).providers.fixture.settings;
      const endpoint={port:Number(new URL(config.baseURL).port),token:config.apiKey};
      const first=await send(endpoint);
      expect(first.status).toBe(200);
      await first.text();
      const second=await send(endpoint);
      expect(second.status).toBe(unmetered?200:403);
      await second.text();
      expect(reserve).toHaveBeenCalledTimes(unmetered?2:1);
    }finally{await gateway.close();}
  }
});

it.each([
  {foreground:true,customBudget:false,tokenCap:200,expected:200},
  {foreground:true,customBudget:true,tokenCap:200,expected:403},
  {foreground:false,customBudget:false,tokenCap:200,expected:403},
  {foreground:true,customBudget:false,tokenCap:0,expected:403},
])("uses the foreground Token policy for $foreground/$customBudget/$tokenCap",async({foreground,customBudget,tokenCap,expected})=>{
  const catalog:ModelCatalog={
    connections:[{connection_id:"fixture",display_name:"Fixture",provider_type:"openai_compatible",
      base_url:"https://provider.example.invalid/v1",credential_reference:null,enabled:true}],
    profiles:[{model_profile_id:"fixture",connection_id:"fixture",model_id:model,display_name:model,max_output_tokens:128}],
  };
  const reserve=vi.fn(async()=>{});
  const upstream=vi.fn(async()=>new Response("{}"));
  const gateway=await startOpenCodeModel(catalog,{budget:{api_calls:1,global_api_calls:3,api_tokens:tokenCap,
    global_api_tokens:500}},{},"fixture",{reserved_tokens:1000},reserve,[],undefined,undefined,upstream,undefined,
    {foreground,customBudget});
  try{
    const settings=JSON.parse(gateway.configContent).providers.fixture.settings;
    const endpoint={port:Number(new URL(settings.baseURL).port),token:settings.apiKey};
    const first=await send(endpoint,"fixture ".repeat(8000));
    expect(first.status).toBe(expected);
    await first.text();
    if(expected===200){
      expect(gateway.usage().reserved).toBeGreaterThan(64000);
      const second=await send(endpoint);
      expect(second.status).toBe(403);
      await second.text();
      expect(gateway.usage().interruption?.message).toContain("模型请求预算");
    } else {
      expect(gateway.usage().interruption?.message).toContain("Token 预算不足");
    }
    expect(reserve).toHaveBeenCalledTimes(expected===200?1:0);
    expect(upstream).toHaveBeenCalledTimes(expected===200?1:0);
  }finally{await gateway.close();}
});

it.each([
  {foreground:true,configured:7200,effective:7200},
  {foreground:true,configured:45,effective:45},
  {foreground:false,configured:7200,effective:600},
])("applies a $effective second online deadline (foreground: $foreground)",async({foreground,configured,effective})=>{
  const catalog:ModelCatalog={
    connections:[{connection_id:"fixture",display_name:"Fixture",provider_type:"openai_compatible",
      base_url:"https://provider.example.invalid/v1",credential_reference:null,enabled:true}],
    profiles:[{model_profile_id:"fixture",connection_id:"fixture",model_id:model,display_name:model,max_output_tokens:128}],
  };
  const reserve=vi.fn(async()=>{});
  const upstream=vi.fn(async()=>new Response("{}"));
  const clock=vi.spyOn(Date,"now");
  const now=Date.now();
  clock.mockReturnValue(now);
  const gateway=await startOpenCodeModel(catalog,{budget:{task_seconds:configured,api_calls:2,global_api_calls:2,
    global_api_tokens:5000,api_tokens:5000}},{},"fixture",undefined,reserve,[],undefined,undefined,upstream,undefined,{foreground});
  try{
    expect(gateway.deadline).toBe(now+effective*1000);
    const config=JSON.parse(gateway.configContent).providers.fixture.settings;
    const endpoint={port:Number(new URL(config.baseURL).port),token:config.apiKey};
    clock.mockReturnValue(now+(effective>600?601:effective-5)*1000);
    const allowed=await send(endpoint);
    expect(allowed.status).toBe(200);
    await allowed.text();

    clock.mockReturnValue(now+effective*1000);
    const timedOut=await send(endpoint);
    expect(timedOut.status).toBe(403);
    await timedOut.text();
    expect(gateway.usage().interruption).toMatchObject({source:"gateway",category:"time",status:504,
      message:`本轮执行达到总时限（${effective} 秒）`});
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(upstream).toHaveBeenCalledTimes(1);
  }finally{clock.mockRestore();await gateway.close();}
});

it("uses the production local policy beyond the former request, token estimate and turn limits",async()=>{
  const upstream=await listen(response=>response.end("{}"));
  const catalog:ModelCatalog={connections:[{connection_id:"local",display_name:"Local fixture",provider_type:"ollama",base_url:upstream.url,credential_reference:null,enabled:true}],
    profiles:[{model_profile_id:"local",connection_id:"local",model_id:model,display_name:model,max_output_tokens:128}]};
  const gateway=await startOpenCodeModel(catalog,{budget:{task_seconds:600,api_calls:32,api_tokens:2_000_000}}, {},"local");
  const config=JSON.parse(gateway.configContent);
  const endpoint={port:Number(new URL(config.providers.local.settings.baseURL).port),token:config.providers.local.settings.apiKey};
  const now=Date.now();
  const clock=vi.spyOn(Date,"now").mockReturnValue(now+601_000);
  try{
    expect(gateway.durationMs).toBeNull();
    for(let i=0;i<35;i++){
      const reply=await send(endpoint,"a".repeat(65_536));
      expect(reply.status).toBe(200);
      await reply.text();
    }
    expect(gateway.usage().upstreamRequests).toBe(35);
    expect(gateway.usage().reserved).toBeGreaterThan(2_000_000);
    expect((await send(endpoint,"a".repeat(2_000_000))).status).toBe(413);
    expect(gateway.usage().upstreamRequests).toBe(35);
  }finally{clock.mockRestore();await gateway.close();await upstream.close();}
},15_000);

it("uses valid stream activity and lets heartbeat-only streams expire",async()=>{
  let requests=0;
  const upstream=await listen(response=>{
    response.writeHead(200,{"Content-Type":"text/event-stream"});
    const silent=++requests===2;
    let index=0;
    const timer=setInterval(()=>{
      response.write(silent?": heartbeat\n\ndata: {}\n\n":chunk(index===0?{reasoning_content:"thinking"}:{content:`token-${index}`}));
      if(!silent&&++index===6){
        clearInterval(timer);
        response.end('data: {"choices":[],"usage":{"prompt_tokens":16,"completion_tokens":6,"total_tokens":22}}\n\ndata: [DONE]\n\n');
      }
    },65);
    response.once("close",()=>clearInterval(timer));
  });
  const gateway=await startCompatibleGateway(model,{baseUrl:upstream.url+"/v1"},{requests:null,durationMs:null,inputBytes:4096,maxOutput:128,
    firstActivityMs:220,idleActivityMs:220});
  try{
    expect(await (await send(gateway)).text()).toContain("token-5");
    expect(gateway.usage().actualUsage).toEqual({requests:1,input:16,output:6,total:22});
    expect(gateway.usage().lastActivityAt).toBeGreaterThan(0);
    expect(gateway.usage().interruption).toBeUndefined();
    await expect(async()=>{const response=await send(gateway);await response.text();}).rejects.toThrow();
    expect(gateway.usage().interruption).toMatchObject({category:"time",status:504,
      message:"等待模型首次有效响应超时（0.22 秒）"});
    await wait(1);
  }finally{await gateway.close();await upstream.close();}
});

it.each([
  {requestMs:600,durationMs:2000,message:"单次模型请求达到总时限"},
  {requestMs:2000,durationMs:600,message:"本轮执行达到总时限"},
  {requestMs:2000,durationMs:2000,message:"模型输出已中断"},
])("reports the timeout phase as $message",async({requestMs,durationMs,message})=>{
  let attempts=0;
  const idle=message==="模型输出已中断";
  const upstream=await listen(response=>{
    attempts++;
    response.writeHead(200,{"Content-Type":"text/event-stream"});
    response.write(chunk({content:"Started"}));
    const timer=setInterval(()=>response.write(idle?": heartbeat\n\n":chunk({content:"Progress"})),70);
    response.once("close",()=>clearInterval(timer));
  });
  const gateway=await startCompatibleGateway(model,{baseUrl:upstream.url+"/v1"},{requests:3,durationMs,requestMs,
    inputBytes:4096,maxOutput:128,firstActivityMs:500,idleActivityMs:400});
  try{
    const reply=await send(gateway);
    expect(reply.status).toBe(200);
    await expect(reply.text()).rejects.toThrow();
    expect(gateway.usage().interruption).toMatchObject({source:"gateway",category:"time",status:504,
      message:expect.stringContaining(message)});
    expect((await send(gateway)).status).toBe(403);
    expect(attempts).toBe(1);
  }finally{await gateway.close();await upstream.close();}
});

it("reconnects before local output once and stops unchanged repeated exchanges",async()=>{
  let attempts=0;
  const gateway=await startCompatibleGateway(model,{baseUrl:"http://127.0.0.1:1/v1"},{requests:null,durationMs:null,inputBytes:4096,maxOutput:128,
    retryConnection:true,firstActivityMs:3000,idleActivityMs:3000,request:async()=>{
      if(++attempts===1)throw new Error("controlled disconnection before response headers");
      return new Response(chunk({content:"same verified response"})+"data: [DONE]\n\n",{headers:{"content-type":"text/event-stream"}});
    }});
  try{
    for(let index=0;index<6;index++)expect(await (await send(gateway)).text()).toContain("same verified response");
    const denied=await send(gateway);
    expect(denied.status).toBe(403);
    expect(gateway.usage().interruption).toMatchObject({category:"loop",status:409});
    expect(attempts).toBe(7);
    expect(gateway.usage().providerRetries).toBe(1);
  }finally{await gateway.close();}
});

it("relays requests beyond the old 2 MB ceiling for a large context profile",async()=>{
  const catalog:ModelCatalog={
    connections:[{connection_id:"fixture",display_name:"Fixture",provider_type:"openai_compatible",base_url:"https://provider.example.invalid/v1",credential_reference:null,enabled:true}],
    profiles:[{model_profile_id:"fixture",connection_id:"fixture",model_id:model,display_name:model,context_window:1000000,max_output_tokens:32768}]
  };
  const reserve=vi.fn(async()=>{});
  const upstream=vi.fn(async()=>new Response("{}"));
  const gateway=await startOpenCodeModel(catalog,{},{},"fixture",undefined,reserve,[],undefined,undefined,upstream,undefined,{unlimitedOnline:true});
  try{
    const config=JSON.parse(gateway.configContent).providers.fixture.settings;
    const endpoint={port:Number(new URL(config.baseURL).port),token:config.apiKey};
    const response=await send(endpoint,"a".repeat(3_000_000));
    expect(response.status).toBe(200);
    await response.text();
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(upstream).toHaveBeenCalledTimes(1);
    const rejected=await send(endpoint,"a".repeat(modelRequestByteLimit(1000000)));
    expect(rejected.status).toBe(413);
    await rejected.text();
    expect(upstream).toHaveBeenCalledTimes(1);
  }finally{await gateway.close();}
},20000);

it("reports latest request context separately from cumulative usage",async()=>{
  const samples: Array<{input:number;output:number;source:string}>=[];
  let count=0;
  const gateway=await startCompatibleGateway(model,{baseUrl:"http://127.0.0.1:1/v1"},{
    requests:null,durationMs:null,inputBytes:4096,maxOutput:128,onContext:sample=>samples.push(sample),
    request:async()=>new Response('data: '+JSON.stringify({choices:[{delta:{content:"ok"}}],usage:{prompt_tokens:++count===1?200:50,completion_tokens:10,total_tokens:count===1?210:60}})+'\n\ndata: [DONE]\n\n',{headers:{"content-type":"text/event-stream"}})
  });
  try{
    await (await send(gateway,"first")).text();
    await (await send(gateway,"shorter")).text();
    expect(samples.filter(s=>s.source==="provider").map(s=>s.input)).toEqual([200,50]);
    expect(samples.filter(s=>s.source==="estimated")).toHaveLength(2);
    expect(gateway.usage().actualUsage.input).toBe(250);
  }finally{await gateway.close();}
});
