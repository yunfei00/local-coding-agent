import {describe,expect,it} from "vitest";
import {createServer} from "node:http";
import {classifyProviderLimit,retryAfterMs} from "./gatewayRateLimit";
import {startCompatibleGateway} from "./localModelGateway";

describe("model limits",()=>{
  it("distinguishes request rate, token rate, exhaustion and ambiguous responses",()=>{
    expect(classifyProviderLimit(429,{error:{code:"Throttling.RateQuota"}})?.category).toBe("request_rate");
    expect(classifyProviderLimit(429,{code:"Throttling.AllocationQuota"})?.category).toBe("token_rate");
    expect(classifyProviderLimit(429,{error:{code:"insufficient_quota",message:"Your token-plan quota has been exhausted"}})?.category).toBe("quota");
    expect(classifyProviderLimit(403,{code:"FreeQuotaExhausted"})?.category).toBe("quota");
    expect(classifyProviderLimit(429,{message:"cannot process"})?.category).toBe("unknown_rate");
    expect(retryAfterMs("2",100)).toBe(2000);
    expect(retryAfterMs("Thu, 01 Jan 1970 00:00:03 GMT",1500)).toBe(1500);
    expect(retryAfterMs("-1",0)).toBeUndefined();
  });

  it("honors Retry-After for one actual retry and preserves the same model and reservation",async()=>{
    const attempts:number[]=[];
    const models:string[]=[];
    let reservations=0;
    const server=createServer(async(req,res)=>{
      let raw="";
      for await(const chunk of req)raw+=String(chunk);
      attempts.push(Date.now());
      models.push(JSON.parse(raw).model);
      if (attempts.length===1) {
        res.writeHead(429,{"retry-after":"1"});
        return res.end(JSON.stringify({error:{code:"Throttling.AllocationQuota"}}));
      }
      res.end("{}");
    });
    await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
    const port=(server.address() as {port:number}).port;
    const relay=await startCompatibleGateway("selected",{baseUrl:`http://127.0.0.1:${port}/v1`},{
      requests:3,inputBytes:4096,maxOutput:64,durationMs:5000,reserve:async()=>{reservations++;},
    });
    try {
      const reply=await fetch(`http://127.0.0.1:${relay.port}/v1/chat/completions`,{method:"POST",
        headers:{authorization:"Bearer "+relay.token},body:JSON.stringify({model:"selected",messages:[]})});
      expect(reply.status).toBe(200);
      await reply.text();
      expect(attempts[1]-attempts[0]).toBeGreaterThanOrEqual(950);
      expect(models).toEqual(["selected","selected"]);
      expect(reservations).toBe(2);
      expect(relay.usage().providerRetries).toBe(1);
    } finally {
      await relay.close();
      server.closeAllConnections();
      await new Promise<void>(resolve=>server.close(()=>resolve()));
    }
  });
});
