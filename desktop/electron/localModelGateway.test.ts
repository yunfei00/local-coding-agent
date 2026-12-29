import {describe,it,expect} from "vitest";
import {createHash,randomUUID} from "node:crypto";
import {createServer} from "node:http";
import {startCompatibleGateway,startLocalModelGateway} from "./localModelGateway";
describe("local model gateway",()=>{
  it("authorizes tool-origin images on demand even with zero initial attachments",async()=>{
    const received:unknown[]=[];
    let approvals=0, allow=false;
    const gateway=await startCompatibleGateway("glm-5.3-flash",{baseUrl:"http://127.0.0.1:1/v1"},{
      requests:null,inputBytes:4096,maxOutput:128,durationMs:5000,allowTools:true,
      vision:{minImages:0,authorize:async()=>{approvals++;return allow;}},
      request:async(_url,init)=>{received.push(JSON.parse(String(init?.body)));return new Response("{}");}
    });
    const call=async(messages:unknown[])=>{
      const response=await fetch("http://127.0.0.1:"+gateway.port+"/v1/chat/completions",{
        method:"POST",headers:{authorization:"Bearer "+gateway.token},
        body:JSON.stringify({model:"glm-5.3-flash",messages})
      }); await response.text(); return response.status;
    };
    const text={role:"user",content:"read file"};
    const toolImage={role:"tool",tool_call_id:"read1",content:[{type:"image_url",image_url:{url:"data:image/png;base64,AAAA"}}]};
    try{
      expect(await call([text])).toBe(200);
      expect(approvals).toBe(0);
      expect(await call([text,toolImage])).toBe(403);
      expect(received).toHaveLength(1);
      allow=true;
      expect(await call([text,toolImage])).toBe(200);
      expect(await call([text,toolImage])).toBe(200);
      expect(approvals).toBe(2);
      expect(received).toHaveLength(3);
      expect(received[2]).toMatchObject({messages:[text,toolImage]});
    }finally{await gateway.close();}
  });
  it("records effective output limits and upstream truncations without replaying requests",async()=>{
    const caps:number[]=[];
    const gateway=await startCompatibleGateway("gemma4:31b",{baseUrl:"http://127.0.0.1:1/v1"},{
      requests:null,inputBytes:4096,maxOutput:8192,durationMs:5000,
      request:async(_url,init)=>{
        const body=JSON.parse(String(init?.body));
        caps.push(body.max_tokens);
        const reason=caps.length===1?"length":"stop";
        return new Response("data: "+JSON.stringify({choices:[{delta:{content:"fixture"},finish_reason:reason}]})+"\n\ndata: [DONE]\n\n",
          {headers:{"content-type":"text/event-stream"}});
      }
    });
    const call=async(max_tokens:number)=>{
      const response=await fetch("http://127.0.0.1:"+gateway.port+"/v1/chat/completions",{
        method:"POST",headers:{authorization:"Bearer "+gateway.token},
        body:JSON.stringify({model:"gemma4:31b",messages:[{role:"user",content:"fixture"}],stream:true,max_tokens})
      });
      expect(response.status).toBe(200);
      await response.text();
    };
    try{
      await call(16384);
      await expect.poll(()=>gateway.usage()).toMatchObject({lastRequestedOutput:8192,lastFinishReason:"length",truncatedRequests:1,incompleteOutput:true});
      await call(4096);
      await expect.poll(()=>gateway.usage()).toMatchObject({lastRequestedOutput:4096,lastFinishReason:"stop",truncatedRequests:1,incompleteOutput:false});
      expect(caps).toEqual([8192,4096]);
    }finally{await gateway.close();}
  });
  it.each([
    ["large SSE with bounded lines", "text/event-stream", 16 * 1024, 160, false],
    ["oversized SSE line", "text/event-stream", 1024 * 1024 + 1, 1, true],
    ["oversized SSE stream", "text/event-stream", 16 * 1024, 300, true],
    ["oversized JSON body", "application/json", 2 * 1024 * 1024 + 1, 1, true],
  ] as const)("handles %s", async (_name, type, size, count, truncated) => {
    const content = "x".repeat(size);
    const frame = type === "text/event-stream"
      ? `data: ${JSON.stringify({choices: [{delta: {content}}]})}\n\n`
      : JSON.stringify({content});
    const terminal = 'data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
    const encoder = new TextEncoder();
    let sent = 0;
    const gateway = await startCompatibleGateway("fixture", {baseUrl: "http://127.0.0.1:1/v1"}, {
      requests: 1, inputBytes: 4096, maxOutput: 8192, durationMs: 5000,
      request: async () => new Response(new ReadableStream({
        pull(controller) {
          if (sent++ < count) controller.enqueue(encoder.encode(frame));
          else {
            if (type === "text/event-stream") controller.enqueue(encoder.encode(terminal));
            controller.close();
          }
        },
      }), {headers: {"content-type": type}}),
    });
    try {
      const read = async () => {
        const response = await fetch(`http://127.0.0.1:${gateway.port}/v1/chat/completions`, {
          method: "POST", headers: {authorization: `Bearer ${gateway.token}`},
          body: JSON.stringify({model: "fixture", messages: [{role: "user", content: "fixture"}], stream: true}),
        });
        return response.text();
      };
      if (truncated) await expect(read()).rejects.toThrow();
      else {
        const response = await read();
        expect(response.length).toBe(frame.length * count + terminal.length);
        expect(response.endsWith(terminal)).toBe(true);
      }
      await expect.poll(() => gateway.usage()).toMatchObject({
        incompleteOutput: truncated, truncatedRequests: Number(truncated), upstreamRequests: 1,
      });
    } finally {
      await gateway.close();
    }
  });

  it("authenticates, restricts model and tools, and enforces request budget",async()=>{
    let forwarded=0;
    const upstream=createServer(async(req,res)=>{
      forwarded++;
      let raw="";for await(const chunk of req)raw+=String(chunk);
      const body=JSON.parse(raw);
      res.writeHead(200,{"content-type":"application/json"});
      res.end(JSON.stringify({model:body.model,max:body.max_tokens}));
    });
    await new Promise<void>(resolve=>upstream.listen(0,"127.0.0.1",resolve));
    const address=upstream.address();
    if(!address||typeof address==="string")throw new Error("Missing test address");
    const gateway=await startLocalModelGateway("gemma4:31b",address.port,{requests:1,inputBytes:4096,maxOutput:128,durationMs:30000});
    const url="http://127.0.0.1:"+gateway.port+"/v1/chat/completions";
    const call=(body:unknown,token=gateway.token)=>fetch(url,{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},body:JSON.stringify(body)});
    const body={model:"gemma4:31b",messages:[{role:"user",content:"hello"}]};
    try{
      expect((await call(body,"wrong")).status).toBe(401);
      expect((await call({...body,model:"other"})).status).toBe(400);
      expect((await call({...body,tools:[{type:"function",function:{name:"write"}}]})).status).toBe(403);
      const result=await call(body);
      expect(result.status).toBe(200);
      expect(await result.json()).toEqual({model:"gemma4:31b",max:128});
      expect((await call(body)).status).toBe(403);
      expect(gateway.usage().interruption).toMatchObject({source:"gateway",category:"budget",status:429});
      expect(forwarded).toBe(1);
    }finally{
      await gateway.close();
      await new Promise<void>(resolve=>{upstream.close(()=>resolve());upstream.closeAllConnections();});
    }
  });

  it("forwards complete source evidence from tool results to the configured Ollama endpoint", async () => {
    const marker = randomUUID();
    const messages = [
      {role:"user",content:"请读取源码并核对调用关系。"},
      {role:"assistant",content:null,tool_calls:[{id:"call_read",type:"function",
        function:{name:"read",arguments:JSON.stringify({filePath:"src/pricing.py"})}}]},
      {role:"tool",tool_call_id:"call_read",content:"def calculate_total(): pass\n".repeat(3000) + "# " + marker},
    ];
    let forwarded: unknown;
    const upstream = createServer(async (request,response) => {
      let body = "";
      for await (const chunk of request) body += String(chunk);
      forwarded = JSON.parse(body);
      response.end("{}");
    });
    await new Promise<void>(resolve => upstream.listen(0,"127.0.0.1",resolve));
    const port = (upstream.address() as {port:number}).port;
    const gateway = await startLocalModelGateway("gemma4:31b",port,{
      requests:1,inputBytes:262144,maxOutput:1024,durationMs:5000,allowTools:true,
    });
    try {
      const response = await fetch(`http://127.0.0.1:${gateway.port}/v1/chat/completions`,{
        method:"POST",headers:{authorization:"Bearer "+gateway.token},
        body:JSON.stringify({model:"gemma4:31b",messages}),
      });
      expect(response.status).toBe(200);
      await response.text();
      expect(forwarded).toMatchObject({model:"gemma4:31b",messages});
    } finally {
      await gateway.close();
      await new Promise<void>(resolve=>{upstream.close(()=>resolve());upstream.closeAllConnections();});
    }
  });

  it("forwards upstream status while only the configured upstream receives its credential", async () => {
    const observed: Array<string | undefined> = [];
    const fixtureCredential = "fixture-provider-key-not-a-credential";
    const statuses = [401,403,500,429];
    const upstream = createServer((request,response) => {
      observed.push(request.headers.authorization);
      request.resume();
      response.writeHead(statuses[observed.length - 1], {"content-type":"application/json"});
      response.end(JSON.stringify({error:observed.length===4 ? {code:"insufficient_quota",message:`fixture echoed ${fixtureCredential}`} : `fixture upstream echoed ${fixtureCredential}`}));
    });
    await new Promise<void>(resolve => upstream.listen(0,"127.0.0.1",resolve));
    const address = upstream.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture port");
    const gateway = await startCompatibleGateway("selected",{baseUrl:`http://127.0.0.1:${address.port}/v1`,apiKey:fixtureCredential},
      {requests:6,inputBytes:4096,maxOutput:64,durationMs:10000,reserve:async () => {
        if (observed.length === statuses.length) throw new Error("Fixture limit");
      }});
    const call = (caseId:number) => fetch(`http://127.0.0.1:${gateway.port}/v1/chat/completions`,{method:"POST",
      headers:{authorization:"Bearer "+gateway.token},body:JSON.stringify({model:"selected",messages:[{role:"user",content:"fixture "+caseId}]})});
    try {
      for (const status of statuses) {
        const response = await call(status);
        expect(response.status).toBe(status === 429 ? 402 : status);
        expect(await response.text()).not.toContain(fixtureCredential);
      }
      const rejected = await call(429);
      expect(rejected.status).toBe(402);
      expect(await rejected.text()).toContain("额度已耗尽");
      expect(gateway.usage().interruption).toMatchObject({source:"provider",category:"quota",status:429});
      expect(gateway.usage().providerRetries).toBe(0);
      expect(observed).toEqual(statuses.map(() => "Bearer "+fixtureCredential));
      expect(gateway.usage().upstreamRequests).toBe(statuses.length);
      expect(JSON.stringify(gateway.usage())).not.toContain(fixtureCredential);
    } finally {
      await gateway.close();
      await new Promise<void>(resolve=>{upstream.close(()=>resolve());upstream.closeAllConnections();});
    }
  });

  it("bounds each request independently while retaining cumulative byte telemetry and budget", async () => {
    const seen: number[] = [];
    const upstream = createServer(async (request,response) => {
      for await (const _ of request) { /* Read the complete body. */ }
      response.end("{}");
    });
    await new Promise<void>(resolve=>upstream.listen(0,"127.0.0.1",resolve));
    const port = (upstream.address() as {port:number}).port;
    const gateway = await startLocalModelGateway("qwen4-max",port,{
      requests:8,inputBytes:512,maxOutput:64,durationMs:5000,reserveTokens:2100,
      reserve:async bytes=>{seen.push(bytes);},
    });
    const call = (count:number) => fetch(`http://127.0.0.1:${gateway.port}/v1/chat/completions`,{
      method:"POST",headers:{authorization:"Bearer "+gateway.token},
      body:JSON.stringify({model:"qwen4-max",messages:[{role:"user",content:"x".repeat(count)}]}),
    });
    try {
      for (const count of [300,310,320,330]) {
        const result=await call(count);
        expect(result.status).toBe(200);
        await result.text();
      }
      const oversized=await call(512);
      expect(oversized.status).toBe(413);
      expect(await oversized.text()).toContain("512");
      const denied=await call(300);
      expect(denied.status).toBe(403);
      expect(await denied.text()).toContain("Token 预算");
      expect(gateway.usage().bytes).toBeGreaterThan(512*4);
      expect(gateway.usage().upstreamRequests).toBe(4);
      expect(seen).toHaveLength(4);
    } finally {
      await gateway.close();
      await new Promise<void>(resolve=>{upstream.close(()=>resolve());upstream.closeAllConnections();});
    }
  });

  it("sends the exact Kimi ID and completion fields and exposes only bounded protocol diagnostics", async () => {
    const seen: Record<string,unknown>[] = [];
    const secret = "test-secret-should-not-appear";
    const upstream = createServer(async (request,response) => {
      let raw = "";
      for await (const chunk of request) raw += String(chunk);
      expect(request.url).toBe("/configured/v2/chat/completions");
      seen.push(JSON.parse(raw));
      response.writeHead(400,{"content-type":"application/json"});
      response.end(JSON.stringify({error:{code:"invalid_parameter",param:"reasoning_content",
        message:`reasoning_content is required. Echoed private request: ${secret}`}}));
    });
    await new Promise<void>(resolve=>upstream.listen(0,"127.0.0.1",resolve));
    const port = (upstream.address() as {port:number}).port;
    const gateway=await startCompatibleGateway("kimi-k3.1-pro",{baseUrl:`http://127.0.0.1:${port}/configured/v2`,apiKey:secret},
      {requests:2,inputBytes:4096,maxOutput:128,durationMs:5000,allowTools:true,temperature:0.3});
    const message={role:"assistant",content:"之前的答复",reasoning_content:"historical reasoning"};
    try {
      const response=await fetch(`http://127.0.0.1:${gateway.port}/v1/chat/completions`,{method:"POST",
        headers:{authorization:"Bearer "+gateway.token},body:JSON.stringify({model:"kimi-k3.1-pro",messages:[message],
          max_tokens:500,reasoning_effort:"none",thinking:{type:"disabled"},top_p:0.1,stream:true,tool_choice:"auto"})});
      expect(response.status).toBe(400);
      expect(gateway.usage().lastSource).toBe("provider");
      const report=await response.text();
      expect(report).toContain("code=invalid_parameter");
      expect(report).toContain("param=reasoning_content");
      expect(report).not.toContain(secret);
      expect(report).not.toContain("Echoed");
      expect(seen[0]).toEqual({model:"kimi-k3.1-pro",messages:[message],stream:true,max_completion_tokens:128,
        reasoning_effort:"low",tool_choice:"auto"});
    } finally {
      await gateway.close();
      await new Promise<void>(resolve=>{upstream.close(()=>resolve());upstream.closeAllConnections();});
    }
  });
});

describe("bound visual turns after native context compaction",()=>{
  const uri="data:image/png;base64,AQID";
  const other="data:image/png;base64,BAUG";
  const picture=(url:string)=>({type:"image_url",image_url:{url}});
  const prompt="这张截图包含哪些内容？";
  const question={role:"user",content:prompt};
  const meta=(url:string)=>({mime:"image/png",sha256:createHash("sha256")
    .update(Buffer.from(url.split(",")[1],"base64")).digest("hex"),load:async()=>url});
  async function setup(current=false,required=[meta(uri)],authorized=true,inputBytes=4096){
    const calls:unknown[]=[];
    const model="qwen4:35b-a3b";
    const gateway=await startCompatibleGateway(model,{baseUrl:"http://127.0.0.1:1/v1"},{
      requests:null,durationMs:5000,inputBytes,maxOutput:128,allowTools:true,
      vision:{minImages:required.length,authorize:async()=>authorized,recovery:{prompt:()=>prompt,current,originalPrompt:"网页截图",required}},
      request:async(_url,init)=>{calls.push(JSON.parse(String(init?.body)));return new Response("{}");}
    });
    async function call(messages:unknown[]){
      const response=await fetch("http://127.0.0.1:"+gateway.port+"/v1/chat/completions",{
        method:"POST",headers:{authorization:"Bearer "+gateway.token},body:JSON.stringify({model,messages})
      });
      await response.text();return response.status;
    }
    return {gateway,call,calls};
  }
  it("restores a dropped follow-up screenshot without changing SSH or tool messages",async()=>{
    const {call,gateway,calls}=await setup();
    const before={role:"assistant",content:"SSH connected /project"};
    const tool={role:"tool",tool_call_id:"1",content:[picture(other)]};
    try{
      expect(await call([before,question,tool])).toBe(200);
      expect(calls[0]).toMatchObject({messages:[before,{role:"user",content:[{type:"text",text:prompt},picture(uri)]},tool]});
      expect(gateway.usage()).toMatchObject({restoredImages:1,lastImageCount:2,upstreamRequests:1});
    }finally{await gateway.close();}
  });
  it("does not append a duplicate on intact follow-ups",async()=>{
    const {call,gateway,calls}=await setup(false,[{...meta(uri),load:async()=>{throw Error("unexpected read");}}]);
    const messages=[{role:"user",content:[picture(uri)]},question];
    try{
      expect(await call(messages)).toBe(200);
      expect(calls[0]).toMatchObject({messages});
      expect(gateway.usage().restoredImages).toBe(0);
    }finally{await gateway.close();}
  });
  it("restores the current image even if an older user image remains",async()=>{
    const {call,gateway,calls}=await setup(true);
    const old={role:"user",content:[picture(other)]};
    try{
      expect(await call([old,{role:"user",content:[{type:"text",text:prompt}]}])).toBe(200);
      expect(calls[0]).toMatchObject({messages:[old,{role:"user",content:[{type:"text",text:prompt},picture(uri)]}]});
    }finally{await gateway.close();}
  });
  it("keeps the original order when only the second attachment survived",async()=>{
    const {call,gateway,calls}=await setup(false,[meta(uri),meta(other)]);
    const caption={type:"text",text:"网页截图"};
    try{
      expect(await call([{role:"user",content:[caption,picture(other)]},question])).toBe(200);
      expect(calls[0]).toMatchObject({messages:[{role:"user",content:[caption,picture(uri),picture(other)]},question]});
      expect(gateway.usage().restoredImages).toBe(1);
    }finally{await gateway.close();}
  });
  it("never injects into unrelated requests, or reads after denied approval",async()=>{
    let reads=0;
    const ref={...meta(uri),load:async()=>{reads++;return uri;}};
    for(const allowed of [false,true]){
      const {call,gateway,calls}=await setup(false,[ref],allowed);
      try{
        expect(await call([{role:"system",content:prompt},question,{role:"user",content:"different"}])).toBe(400);
        if(!allowed)expect(await call([question])).toBe(403);
        expect(reads).toBe(0);
        expect(calls).toHaveLength(0);
        expect(gateway.usage().lastSource).toBe("gateway");
      }finally{await gateway.close();}
    }
  });
  it("rejects missing or modified images without disclosure",async()=>{
    for(const load of [async()=>other,async()=>{throw Error("private-path");}]){
      const {call,gateway,calls}=await setup(false,[{...meta(uri),load}]);
      try{
        expect(await call([question])).toBe(400);
        expect(calls).toHaveLength(0);
        expect(JSON.stringify(gateway.usage())).not.toContain("private-path");
      }finally{await gateway.close();}
    }
  });
  it("rechecks request size after restoring image data",async()=>{
    const big="data:image/png;base64,"+"AAAA".repeat(300);
    const {call,gateway,calls}=await setup(false,[meta(big)],true,512);
    try{
      expect(await call([question])).toBe(413);
      expect(calls).toHaveLength(0);
    }finally{await gateway.close();}
  });
});
