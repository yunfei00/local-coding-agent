import {expect,it} from "vitest";
import {connectionLabel, modelLabel, type ModelCatalog} from "./modelCatalog";

it("keeps profile identifiers out of ordinary labels and disambiguates duplicate names",()=>{
  const catalog:ModelCatalog={
    connections:[{connection_id:"local",display_name:"Ollama",provider_type:"ollama",base_url:"http://localhost",enabled:true,credential_reference:null}],
    profiles:[{model_profile_id:"profile-a",model_id:"demo",display_name:"示例",connection_id:"local"}],
  };
  expect(connectionLabel(catalog.connections[0])).toBe("Ollama");
  expect(modelLabel(catalog,catalog.profiles[0])).toBe("示例 · Ollama");
  catalog.profiles.push({...catalog.profiles[0],model_id:"other",model_profile_id:"profile-b"});
  expect(modelLabel(catalog,catalog.profiles[0])).toContain("profile-a");
  expect(modelLabel(catalog,catalog.profiles[1])).toContain("profile-b");
});
