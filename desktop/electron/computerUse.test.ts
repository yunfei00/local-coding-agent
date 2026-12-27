import {it,expect} from "vitest";
import {computerRequest,computerFrame} from "./computerUse";
import type {ModelCatalog} from "./openCodeConfig";

const catalog:ModelCatalog={
  connections:[{connection_id:"a",display_name:"LAN",provider_type:"ollama",
    base_url:"http://localhost:11434/api/",enabled:true,credential_reference:null}],
  profiles:[{connection_id:"a",model_profile_id:"one",model_id:"vision:7b",display_name:"local"}]
};

it("resolves explicit Settings profile without sending credentials",()=>{
  expect(computerRequest(catalog,"profile:one"," hello ")).toEqual({
    url:"http://127.0.0.1:11434",model:"vision:7b",task:"hello"
  });
});
it("passes the selected profile's Ollama limits and explicit thinking mode",()=>{
  const selected = {...catalog.profiles[0], context_window: 8192, max_output_tokens: 512,
    temperature: 0.25, ollama_thinking: "off" as const};
  expect(computerRequest({...catalog, profiles: [selected]}, "profile:one", "task")).toEqual({
    url: "http://127.0.0.1:11434", model: "vision:7b", task: "task",
    num_ctx: 8192, num_predict: 512, temperature: 0.25, think: false,
  });
});
it("rejects automatic, disabled, remote and missing selections",()=>{
  for(const selection of ["auto","profile:missing",null])
    expect(()=>computerRequest(catalog,selection,"task")).toThrow();
  for(const change of [{enabled:false},{base_url:"http://8.8.8.8"},{provider_type:"openai_compatible" as const}])
    expect(()=>computerRequest({...catalog,connections:[{...catalog.connections[0],...change}]},"profile:one","task")).toThrow();
});

it("bounds and separates preview data from status text",()=>{
  expect(computerFrame("@frame:/9j/AA==")).toBe("data:image/jpeg;base64,/9j/AA==");
  for(const invalid of ["hello","@frame:javascript:alert(1)","@frame:/9j/<>","@frame:/9j/"+"x".repeat(256000)])
    expect(computerFrame(invalid)).toBeUndefined();
});
