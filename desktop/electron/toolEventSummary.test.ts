import {describe,it,expect} from "vitest";
import {redactToolData,recoverOpenCodeTools,summarizeToolEvent} from "./toolEventSummary";
describe("tool event metadata",()=>{
 it("uses pinned native identifiers and redacts sensitive arguments and output",()=>{
  const event=redactToolData(summarizeToolEvent("session.tool.called",{
    id:"call-1",assistantMessageID:"msg-1",name:"write",input:{filePath:"calc.html",token:"SECRET"},
  })!,["SECRET"]);
  expect(event).toMatchObject({callId:"msg-1:call-1",name:"write",input:{filePath:"calc.html",token:"<已隐去>"}});
  expect(JSON.stringify(event)).not.toContain("SECRET");
 });
 it("rejects malformed identifiers and unrelated ephemeral events",()=>{
  expect(summarizeToolEvent("session.tool.called",{id:"bad\nidentifier"})).toBeUndefined();
  expect(summarizeToolEvent("session.tool.input.delta",{id:"valid"})).toBeUndefined();
 });
 it("recovers named terminal results from the admitted message and keeps the event correlation ID",()=>{
  const user={type:"user",id:"current"};
  const reply={type:"assistant",id:"msg-1",content:[{type:"tool",id:"call-1",name:"shell",
    time:{start:100,end:150},state:{status:"completed",input:{command:"echo ok"},content:[{type:"text",text:"ok"}],metadata:{exit:0}}}]};
  const tools=recoverOpenCodeTools({data:[reply,user,reply,{type:"idle"},reply]},user.id,new Set());
  expect(tools).toEqual([expect.objectContaining({callId:"msg-1:call-1",name:"shell",status:"completed",
    text:"ok",input:{command:"echo ok"},durationMs:50,exitCode:0})]);
 });
});
