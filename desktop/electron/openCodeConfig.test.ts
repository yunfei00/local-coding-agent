import {describe,it,expect} from "vitest";
import {buildOpenCodeConfig,resolveOpenCodeModelLimits,modelRequestByteLimit,type ModelCatalog} from "./openCodeConfig";

const catalog:ModelCatalog={
  connections:[
    {connection_id:"online",display_name:"API",provider_type:"openai_compatible",base_url:"https://example.invalid/v1",credential_reference:null,enabled:true},
    {connection_id:"local",display_name:"Local",provider_type:"ollama",base_url:"http://127.0.0.1:11434",credential_reference:null,enabled:true}
  ],
  profiles:[
    {model_profile_id:"a",connection_id:"online",model_id:"same-model",display_name:"Online",context_window:1000000,max_output_tokens:65536},
    {model_profile_id:"b",connection_id:"local",model_id:"same-model",display_name:"Local",context_window:65536,max_output_tokens:8192}
  ]
};
describe("P4 OpenCode model limits",()=>{
  it("preserves independent limits even for identical model IDs",()=>{
    const spec=buildOpenCodeConfig({catalog,config:{},credentials:{}});
    expect(spec.providers!.online.models["same-model"].limit).toEqual({context:1000000,output:65536});
    expect(spec.providers!.local.models["same-model"].limit).toEqual({context:65536,output:8192});
  });
  it("uses the selected profile only",()=>{
    const spec=buildOpenCodeConfig({catalog,config:{},credentials:{},selectedProfileId:"b"});
    expect(Object.keys(spec.providers!)).toEqual(["local"]);
    expect(spec.model).toBe("local/same-model");
  });
  it("resolves explicit defaults and rejects invalid limits",()=>{
    const p=catalog.profiles[0];
    expect(resolveOpenCodeModelLimits({...p,context_window:null,max_output_tokens:null})).toEqual({context:32768,output:2048});
    expect(resolveOpenCodeModelLimits({...p,context_window:1048576,max_output_tokens:131072})).toEqual({context:1048576,output:131072});
    expect(()=>resolveOpenCodeModelLimits({...p,context_window:1048577})).toThrow();
    expect(()=>resolveOpenCodeModelLimits({...p,context_window:8192,max_output_tokens:8192})).toThrow();
  });
});

describe("P10 long-context regression matrix",()=>{
  for(const context of [16384,32768,65536,131072,262144,524288,1000000,1048576]){
    it("propagates context "+context+" and independent output",()=>{
      const output=Math.min(32768,context/4|0);
      const configured={...catalog,profiles:[{...catalog.profiles[0],context_window:context,max_output_tokens:output}]};
      const spec=buildOpenCodeConfig({catalog:configured,config:{},credentials:{},selectedProfileId:"a"});
      expect(spec.providers!.online.models["same-model"].limit).toEqual({context,output});
      expect(modelRequestByteLimit(context)).toBeGreaterThanOrEqual(context*12);
      expect(modelRequestByteLimit(context,true)).toBeLessThanOrEqual(32*1024*1024);
    });
  }
  it("retains the legacy transport floor and increases capacity for large models",()=>{
    expect(modelRequestByteLimit(32768)).toBe(2000000);
    expect(modelRequestByteLimit(1000000)).toBeGreaterThan(modelRequestByteLimit(32768));
    expect(modelRequestByteLimit(1048576,true)).toBeLessThanOrEqual(32*1024*1024);
  });
});
