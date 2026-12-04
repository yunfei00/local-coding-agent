import {expect,it} from "vitest";
import {bindSkillValues,parseSkillParameterSchema} from "./skillParameters";

it("preserves typed defaults and rejects invalid dates, traversal and changed definitions",()=>{
  const schema=parseSkillParameterSchema({schema_version:1,fields:[
    {id:"enabled",label:"启用",type:"boolean",required:true,default:false},
    {id:"day",label:"日期",type:"date",required:true},
    {id:"source",label:"文件",type:"file",required:true},
    {id:"mode",label:"模式",type:"enum",required:false,choices:["stable","beta"]},
  ]});
  expect({...bindSkillValues(schema,{day:"2028-02-29",source:"data/input.txt",mode:"beta"})}).toEqual({enabled:false,day:"2028-02-29",source:"data/input.txt",mode:"beta"});
  expect(()=>bindSkillValues(schema,{day:"2026-02-29",source:"data/input.txt"})).toThrow(/day/);
  expect(()=>bindSkillValues(schema,{day:"2028-02-29",source:"../input.txt"})).toThrow(/source/);
  expect(()=>bindSkillValues(schema,{day:"2028-02-29",source:"data/input.txt",old:"something"})).toThrow(/变更/);
});

it("permits only references for secret parameters and excludes embedded URL authority",()=>{
  expect(()=>parseSkillParameterSchema({schema_version:1,fields:[{id:"password",label:"密码",type:"string",required:true}]})).toThrow();
  const schema=parseSkillParameterSchema({schema_version:1,fields:[
    {id:"account",label:"凭据",type:"credential",required:true},
    {id:"destination",label:"地址",type:"url",required:true},
  ]});
  expect(()=>bindSkillValues(schema,{account:"opaque-plaintext",destination:"https://example.invalid/"})).toThrow(/account/);
  const account="12345678-1234-1234-1234-123456789abc";
  expect(()=>bindSkillValues(schema,{account,destination:"https://person@example.invalid/"})).toThrow(/destination/);
  expect(bindSkillValues(schema,{account,destination:"https://example.invalid/"}).account).toBe(account);
});
