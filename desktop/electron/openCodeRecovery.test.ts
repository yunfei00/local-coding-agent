import {describe,it,expect,vi} from "vitest";
import {inspectOriginalSession,recoverCompletedExchange,reconcileRecoveredOutcome} from "./openCodeRecovery";
describe("original session recovery",()=>{
 it("only reads original identity and active state",async()=>{
  const request=vi.fn(async(route:string)=>route.endsWith("/active")?{}:{data:{id:"original",outcome:"interrupted"}});
  expect(await inspectOriginalSession({request},"original")).toMatchObject({active:false,outcome:"interrupted",canResume:false,verified:false});
  expect(request.mock.calls).toEqual([["/api/session/original"],["/api/session/active"]]);
 });
 it("rejects mismatched identity",async()=>{
  await expect(inspectOriginalSession({request:async()=>({data:{id:"other"}})},"original")).rejects.toThrow("identity");
 });
 it("never authorizes resume even when active",async()=>{
  const request=async(route:string)=>route.endsWith("/active")?{original:{}}:{data:{id:"original"}};
  expect(await inspectOriginalSession({request},"original")).toMatchObject({active:true,canResume:false});
 });
});

it("requires the current admitted message and its own terminal marker", () => {
  const stale = {type:"idle",outcome:"succeeded"};
  const user = {type:"user",id:"msg_current"};
  const reply = {type:"assistant",content:[{type:"reasoning",text:"do not use"},{type:"tool",text:"discard"},{type:"text",text:"real reply"}]};
  expect(recoverCompletedExchange({data:[stale,user,reply]},user.id)).toBeUndefined();
  expect(recoverCompletedExchange({data:[stale,user,reply,stale]},"msg_other")).toBeUndefined();
  expect(recoverCompletedExchange({data:[stale,user,reply,stale]},user.id)).toEqual({outcome:"succeeded",text:"real reply"});
  expect(recoverCompletedExchange({data:[user,{type:"idle",outcome:"failed"},reply,stale]},user.id)).toEqual({outcome:"failed",text:""});
  const next = {type:"user",id:"msg_next"};
  expect(recoverCompletedExchange({data:[user,next,reply,stale]},user.id)).toBeUndefined();
  expect(recoverCompletedExchange({data:[user,next,reply,stale]},user.id,new Set([next.id]))).toEqual({outcome:"succeeded",text:"real reply"});
  const failed = {type:"assistant",finish:"error",content:[{type:"text",text:"uncertain prefix from a timed out provider"}]};
  expect(recoverCompletedExchange({data:[user,failed,reply,stale]},user.id)).toEqual({outcome:"succeeded",text:"real reply"});
});

describe("reconcileRecoveredOutcome", () => {
  it("promotes durable succeeded outcome when terminal event is missing or failed", () => {
    expect(reconcileRecoveredOutcome({outcome:"succeeded",text:"ok"}, {terminal:false,finished:false,outcome:"failed"}))
      .toEqual({terminal:true,finished:true,outcome:"succeeded",recoveredSucceeded:true});
    expect(reconcileRecoveredOutcome({outcome:"succeeded",text:"ok"}, {terminal:true,finished:true,outcome:"failed"}))
      .toEqual({terminal:true,finished:true,outcome:"succeeded",recoveredSucceeded:true});
  });

  it("does not override a succeeded event with recovered failure", () => {
    expect(reconcileRecoveredOutcome({outcome:"failed",text:""}, {terminal:true,finished:true,outcome:"succeeded"}))
      .toEqual({terminal:true,finished:true,outcome:"succeeded",recoveredSucceeded:false});
  });

  it("applies recovered failure/interrupted when current outcome is not succeeded", () => {
    expect(reconcileRecoveredOutcome({outcome:"failed",text:""}, {terminal:false,finished:false,outcome:"failed"}))
      .toEqual({terminal:true,finished:true,outcome:"failed",recoveredSucceeded:false});
    expect(reconcileRecoveredOutcome({outcome:"interrupted",text:""}, {terminal:true,finished:true,outcome:"failed"}))
      .toEqual({terminal:true,finished:true,outcome:"interrupted",recoveredSucceeded:false});
  });

  it("keeps current state when no recovery is available", () => {
    expect(reconcileRecoveredOutcome(undefined, {terminal:false,finished:false,outcome:"failed"}))
      .toEqual({terminal:false,finished:false,outcome:"failed",recoveredSucceeded:false});
  });
});
