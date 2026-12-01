import {it,expect} from "vitest";
import {buildNativeMcpConfig,type StoredMcpServer} from "./openCodeMcpConfig";
const base:StoredMcpServer={id:"mcp_test",name:"test",transport:"stdio",command:"python",args:["server.py"],enabled:true,trusted:true,timeout_seconds:30};
it("maps trusted stdio without shell concatenation",()=>{
 expect(buildNativeMcpConfig([base],{}).servers.mcp_test).toMatchObject({type:"local",command:["python","server.py"],codemode:false,pool:false,timeout:{startup:30000}});
});
it("excludes disabled or untrusted servers",()=>{
 expect(Object.keys(buildNativeMcpConfig([{...base,trusted:false},{...base,enabled:false}],{}).servers)).toEqual([]);
});
it("maps HTTP credentials and rejects insecure URLs or missing secrets",()=>{
 const remote={...base,transport:"streamable_http",url:"https://example.invalid/mcp",secret_env_keys:["Authorization"]};
 expect(buildNativeMcpConfig([remote],{mcp_test:{Authorization:"Bearer test"}}).servers.mcp_test).toMatchObject({type:"remote",headers:{Authorization:"Bearer test"},oauth:false});
 expect(()=>buildNativeMcpConfig([remote],{})).toThrow();
 expect(()=>buildNativeMcpConfig([{...remote,url:"http://example.invalid/mcp"}],{})).toThrow();
});
