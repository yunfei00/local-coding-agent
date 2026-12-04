import {describe,expect,it,vi} from "vitest";
import {analyzeWithModels,parseModelPolicy,type ModelPolicy} from "./automationModels";

const models=[{id:"remote",online:true,enabled:true},{id:"local",online:false,enabled:true}];
const policy:ModelPolicy={mode:"available",profiles:["remote","local"],requests:2,tokens:512,seconds:5,
  allowOnline:true,allowCharges:true};
const signal=()=>new AbortController().signal;

describe("automation model policy",()=>{
  it("prefers authorized local analysis without contacting the remote profile",async()=>{
    const run=vi.fn(async()=>({text:" verified "}));
    const outcome=await analyzeWithModels(policy,models,run,signal());
    expect(outcome.results).toEqual([{id:"local",text:"verified"}]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("skips online analysis without spending authorization and records the reason",async()=>{
    const run=vi.fn(async()=>({text:"local output"}));
    const outcome=await analyzeWithModels({...policy,mode:"priority",allowCharges:false},models,run,signal());
    expect(outcome.attempts).toEqual([{id:"remote",status:"skipped",reason:"denied"},{id:"local",status:"succeeded"}]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("enforces a shared request budget before dispatching a replacement analysis",async()=>{
    const sent:string[]=[];
    const outcome=await analyzeWithModels({...policy,mode:"all",requests:1},models,async(candidate,reserve)=>{
      await reserve(100,128);
      sent.push(candidate.id);
      return {text:"verified"};
    },signal());
    expect(sent).toEqual(["remote"]);
    expect(outcome).toMatchObject({requests:1,reservedTokens:228,attempts:[
      {id:"remote",status:"succeeded"},{id:"local",status:"failed",reason:"budget"},
    ]});
  });

  it("stops on cancellation and rejects an ambiguous fixed profile",async()=>{
    const controller=new AbortController();
    const run=vi.fn(async()=>{controller.abort();return {failure:"connection" as const};});
    await expect(analyzeWithModels(policy,models,run,controller.signal)).rejects.toThrow();
    expect(run).toHaveBeenCalledTimes(1);
    expect(()=>parseModelPolicy({...policy,mode:"fixed"})).toThrow();
  });
});
