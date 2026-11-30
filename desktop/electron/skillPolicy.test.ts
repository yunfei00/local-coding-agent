import {it,expect} from "vitest";
import {managedSkillIds,allowsSkillRequest} from "./skillPolicy";
it("rejects enabled global/project conflicts but permits disabled duplicates",()=>{
 expect(()=>managedSkillIds([{name:"a",enabled:true}],[{name:"a",enabled:true}])).toThrow();
 expect([...managedSkillIds([{name:"a",enabled:true}],[{name:"a",enabled:false}])]).toEqual(["a"]);
});
it("allows only enabled managed IDs and rejects sensitive or empty requests",()=>{
 const ids=managedSkillIds([{name:"global",enabled:true},{name:"disabled",enabled:false}],[{name:"local",enabled:true}]);
 expect(allowsSkillRequest(ids,["global","local"],false)).toBe(true);
 for(const resources of [[],["disabled"],["foreign"],["global","foreign"],["*"]])expect(allowsSkillRequest(ids,resources,false)).toBe(false);
 expect(allowsSkillRequest(ids,["local"],true)).toBe(false);
});
