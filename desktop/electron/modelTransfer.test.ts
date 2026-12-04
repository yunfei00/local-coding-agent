import {describe,expect,it} from "vitest";
import type {ModelCatalog} from "./openCodeConfig";
import {decryptTransfer,encryptTransfer,mergeModelPackage,readModelPackage,selectTransferModels} from "./modelTransfer";

const catalog:ModelCatalog={
  connections:[{connection_id:"one",display_name:"Fixture API",provider_type:"openai_compatible",
    base_url:"https://fixture.invalid/v1",credential_reference:"connection-one",enabled:true},
  {connection_id:"local",display_name:"Fixture local",provider_type:"ollama",
    base_url:"http://127.0.0.1:11435",credential_reference:null,enabled:true}],
  profiles:[{model_profile_id:"coder",connection_id:"one",model_id:"coding",display_name:"Coding"},
    {model_profile_id:"eye",connection_id:"one",model_id:"vision",display_name:"Visual",supports_vision:true}],
};

describe("model transfer",()=>{
  it("scopes export to the selected profile and strips OS credential references",()=>{
    const {header}=selectTransferModels(catalog,{kind:"profile",id:"eye"},"coder","eye");
    expect(header.catalog.profiles.map(item=>item.model_profile_id)).toEqual(["eye"]);
    expect(header.catalog.connections).toHaveLength(1);
    expect(header.catalog.connections[0].credential_reference).toBeNull();
    expect(header.chat_default).toBe("");
    expect(header.chat_vision).toBe("eye");
  });

  it("encrypts fixture credentials and authenticates the destination and password",async()=>{
    const {header}=selectTransferModels(catalog,{kind:"all"},"coder","eye");
    const password="isolated transfer fixture";
    const simulated="fixture-"+crypto.randomUUID();
    const result=await encryptTransfer(header,{one:simulated},password);
    const contents=JSON.stringify(result);
    expect(contents).not.toContain(simulated);
    expect((await decryptTransfer(readModelPackage(contents),password)).one).toBe(simulated);
    await expect(decryptTransfer(result,"wrong fixture passphrase")).rejects.toThrow(/密码/);
    result.catalog.connections[0].base_url="https://modified.invalid";
    await expect(decryptTransfer(result,password)).rejects.toThrow(/完整性/);
  });

  it("preserves existing IDs and creates a fresh credential slot for a differing secret",()=>{
    const {header}=selectTransferModels(catalog,{kind:"all"},"coder","eye");
    const current=structuredClone(catalog);
    const result=mergeModelPackage(current,header,{one:"fixture-key-a"},"merge",{"connection-one":"fixture-key-b"});
    expect(result.catalog.connections.slice(0,2)).toEqual(current.connections);
    expect(result.catalog.profiles.slice(0,2)).toEqual(current.profiles);
    const added=result.catalog.connections.at(-1)!;
    expect(added.connection_id).not.toEqual("one");
    expect(Object.keys(result.secrets)).toEqual(["connection-"+added.connection_id]);
    expect(result.catalog.profiles.find(item=>item.model_profile_id===result.chat_default)?.connection_id).toBe(added.connection_id);
    expect(current).toEqual(catalog);
  });

  it("keeps accounts sharing the same endpoint distinct when importing without keys",()=>{
    const source={...catalog.connections[0],connection_id:"partner",display_name:"Partner account",credential_reference:null};
    const target={...catalog.connections[0],connection_id:"partner-target",display_name:"Partner account",credential_reference:"partner-key"};
    const imported:ModelCatalog={connections:[source,catalog.connections[0]],profiles:[
      {model_profile_id:"other-model",connection_id:"partner",display_name:"Partner model",model_id:"coding"},catalog.profiles[0],
    ]};
    const {header}=selectTransferModels(imported,{kind:"all"},"coder","");
    const updated=mergeModelPackage({connections:[...catalog.connections,target],profiles:catalog.profiles},header,{},"update",{});
    expect(updated.catalog.connections).toHaveLength(3);
    expect(updated.catalog.profiles.find(profile=>profile.display_name==="Partner model")?.connection_id).toBe("partner-target");
    expect(updated.catalog.profiles.find(profile=>profile.model_profile_id==="coder")?.connection_id).toBe("one");
    expect(updated.catalog.connections.find(connection=>connection.connection_id==="partner-target")?.credential_reference).toBe("partner-key");
    const clean=mergeModelPackage(catalog,header,{},"merge",{});
    expect(clean.catalog.connections.find(connection=>connection.display_name==="Partner account")?.credential_reference).toBeNull();
  });
});
