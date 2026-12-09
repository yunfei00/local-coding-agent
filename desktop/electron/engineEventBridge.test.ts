import {describe,it,expect,vi} from "vitest";
import {translateEngineEvent,EngineEventBridge} from "./engineEventBridge";
describe("OpenCode event bridge",()=>{
  it("filters foreign sessions and never marks execution verified",()=>{
    const raw={data:{type:"session.execution.succeeded",data:{sessionID:"s"}}};
    expect(translateEngineEvent(raw,"other")).toBeUndefined();
    expect(translateEngineEvent(raw,"s")?.payload).toEqual({outcome:"succeeded",verified:false});
    expect(translateEngineEvent({data:{type:"session.text.delta",data:{sessionID:"s",delta:"中文"}}},"s")?.payload).toEqual({delta:"中文"});
  });
  it("maps permission and diff events",()=>{
    const approval=translateEngineEvent({data:{type:"permission.asked",data:{sessionID:"s",requestID:"r1",action:"file.write",resources:["a.txt"],message:"need write"}}},"s");
    expect(approval?.kind).toBe("approval");
    expect((approval?.payload as any).requestId).toBe("r1");
    const diff=translateEngineEvent({data:{type:"session.diff",data:{sessionID:"s",diff:[{path:"a.txt"}]}}},"s");
    expect(diff?.kind).toBe("diff");
  });
  it("keeps reasoning and acknowledged follow-ups distinct from answer deltas",()=>{
    const translate=(type:string,data:Record<string,unknown>)=>translateEngineEvent({data:{type,data:{sessionID:"s",...data}}},"s");
    expect(translate("session.reasoning.delta",{delta:"English reasoning"})?.kind).toBe("reasoning");
    expect(translate("session.text.delta",{delta:"中文正文"})?.kind).toBe("text");
    expect(translate("session.inbox.delivered",{inboxID:"msg_followup"})).toMatchObject({kind:"followup-delivered",payload:{id:"msg_followup"}});
  });
  it("reports native compaction status without exposing summary text",()=>{
    const raw={data:{type:"session.compaction.ended",data:{sessionID:"s",reason:"auto",text:"private summary"}}};
    expect(translateEngineEvent(raw,"s")).toMatchObject({kind:"compaction",payload:{phase:"ended"}});
    expect(JSON.stringify(translateEngineEvent(raw,"s"))).not.toContain("private summary");
    expect(translateEngineEvent(raw,"other")).toBeUndefined();
  });
  it("keeps a large native file event from disconnecting a bounded stream",async()=>{
    const payload={type:"session.tool.success",data:{sessionID:"s",id:"tool1",name:"read",content:[{type:"file",mime:"application/pdf",uri:"data:application/pdf;base64,"+"A".repeat(2*1024*1024)}]}};
    const terminal={type:"session.execution.succeeded",data:{sessionID:"s"}};
    const source={events:vi.fn(async()=>new Response("data: "+JSON.stringify(payload)+"\n\ndata: "+JSON.stringify(terminal)+"\n\n")),request:vi.fn(async()=>({data:{id:"s"}}))};
    const abort=new AbortController();
    const emit=vi.fn(event=>{if(event.kind==="execution-ended")abort.abort();});
    await new EngineEventBridge(source,0,32*1024*1024).follow("s",abort.signal,emit);
    expect(emit.mock.calls.map(call=>call[0].kind)).toEqual(["snapshot","tool","execution-ended"]);
    expect(JSON.stringify(emit.mock.calls[1])).not.toContain("data:application/pdf");
  });
  it("reports a bounded diagnostic for oversized frames",async()=>{
    const source={events:vi.fn(async()=>new Response("data: "+"x".repeat(2000)+"\n\n")),request:vi.fn(async()=>({data:{id:"s"}}))};
    const emit=vi.fn();
    await expect(new EngineEventBridge(source,0,1024).follow("s",new AbortController().signal,emit)).rejects.toThrow("事件数据超限");
    expect(emit.mock.calls.at(-1)?.[0].payload).toMatchObject({reason:"事件数据超限"});
  });
  it("reconnects the event stream without issuing another prompt",async()=>{
    const abort=new AbortController();
    let connection=0;
    const event={type:"session.text.delta",data:{sessionID:"s",delta:"once"}};
    const terminal={type:"session.execution.succeeded",data:{sessionID:"s"}};
    const frame="id: e1\ndata: "+JSON.stringify(event)+"\n\n";
    const source={events:vi.fn(async()=>new Response(++connection===1?frame:frame+"id: e2\ndata: "+JSON.stringify(terminal)+"\n\n")),request:vi.fn(async()=>({data:{id:"s"}}))};
    const emit=vi.fn(event=>{if(event.kind==="execution-ended")abort.abort();});
    await new EngineEventBridge(source,2).follow("s",abort.signal,emit);
    expect(source.events).toHaveBeenCalledTimes(2);
    expect(source.request.mock.calls).toHaveLength(2);
    expect(emit.mock.calls.filter(call=>call[0].kind==="text")).toHaveLength(1);
    expect(emit.mock.calls.map(call=>call[0].kind)).toEqual(["snapshot","text","disconnected","snapshot","execution-ended"]);
  });
  it("reconciles snapshot and fails closed on stream loss",async()=>{
    const source={events:vi.fn(async()=>new Response('data: {"type":"session.execution.interrupted","data":{"sessionID":"s"}}\n\n')),request:vi.fn(async()=>({data:{id:"s",outcome:"interrupted"}}))};
    const emit=vi.fn();
    await expect(new EngineEventBridge(source,0).follow("s",new AbortController().signal,emit)).rejects.toThrow("recovery exhausted");
    expect(emit.mock.calls.map(call=>call[0].kind)).toEqual(["snapshot","execution-ended","disconnected"]);
    expect(source.request).toHaveBeenCalledWith("/api/session/s");
  });
});
