import {describe,it,expect} from "vitest";
import {sharedLocalProfiles,resolveLocalModelLimits} from "./sharedLocalProfiles";
import {buildOpenCodeConfig} from "./openCodeConfig";
describe("shared local profiles",()=>{
 it("uses the same automatic output limits in both local entry points",()=>{
  const connection={connection_id:"local",display_name:"Ollama",provider_type:"ollama" as const,enabled:true,base_url:"http://localhost:11434",credential_reference:null};
  const profile={connection_id:"local",model_profile_id:"local-model",model_id:"gemma4:31b",display_name:"Gemma",context_window:null,max_output_tokens:null};
  const catalog={connections:[connection],profiles:[profile]};
  const spec=buildOpenCodeConfig({catalog,config:{},credentials:{},selectedProfileId:profile.model_profile_id});
  expect(spec.providers?.local.models["gemma4:31b"].limit).toEqual({context:32768,output:8192});
  expect(sharedLocalProfiles(catalog)[0]).toMatchObject({context:32768,maxOutput:8192});
  expect(resolveLocalModelLimits(8192,null)).toEqual({context:8192,maxOutput:2048});
  expect(resolveLocalModelLimits(32768,16384)).toEqual({context:32768,maxOutput:16384});
 });
 it("excludes remote, paid and disabled connections and never exports credentials",()=>{
  const connections=[{connection_id:"a",provider_type:"ollama",enabled:true,base_url:"http://localhost:11434",credential_reference:"secret"},{connection_id:"b",provider_type:"openai_compatible",enabled:true,base_url:"http://localhost:11434"},{connection_id:"c",provider_type:"ollama",enabled:true,base_url:"http://remote:11434"}];
  const profiles=connections.map(c=>({connection_id:c.connection_id,model_profile_id:c.connection_id,model_id:"gemma4:31b",context_window:32768,max_output_tokens:2048}));
  expect(sharedLocalProfiles({connections,profiles})).toEqual([{id:"a",label:"gemma4:31b",model:"gemma4:31b",port:11434,baseUrl:"http://localhost:11434",context:32768,maxOutput:2048}]);
 });
 it("preserves the configured LAN Ollama endpoint and model limits",()=>{
  const connections=[{connection_id:"lan",provider_type:"ollama",enabled:true,base_url:"http://192.168.1.20:11435",credential_reference:"secret"}];
  const profiles=[{connection_id:"lan",model_profile_id:"lan-model",model_id:"gemma4:31b",context_window:32768,max_output_tokens:8192}];
  expect(sharedLocalProfiles({connections,profiles})).toEqual([{id:"lan-model",label:"gemma4:31b",model:"gemma4:31b",port:11435,baseUrl:"http://192.168.1.20:11435",context:32768,maxOutput:8192}]);
 });

 it("preserves 1M context and rejects invalid output limits",()=>{
  const connections=[{connection_id:"lan",provider_type:"ollama",enabled:true,base_url:"http://192.168.1.20:11434"}];
  const profile={connection_id:"lan",model_profile_id:"large",model_id:"qwen4:35b",context_window:1048576,max_output_tokens:131072};
  expect(sharedLocalProfiles({connections,profiles:[profile]})[0]).toMatchObject({context:1048576,maxOutput:131072});
  for(const patch of [{context_window:1048577},{max_output_tokens:131073},{max_output_tokens:63},{context_window:8192,max_output_tokens:8192}]){
   expect(sharedLocalProfiles({connections,profiles:[{...profile,...patch}]})).toEqual([]);
  }
 });
});
