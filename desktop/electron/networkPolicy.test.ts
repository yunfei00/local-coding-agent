import {describe,expect,test} from "vitest";
import {defaultNetworkSettings as defaults,loopback,matchesBypass,parseNetworkSettings,selectNetworkRoute} from "./networkPolicy";

const target=new URL("https://service.example:443/api");
const system={enabled:true,server:"http=manual.example:8080;https=manual.example:8443",bypass:"*.internal.example;<local>"};
describe("application network routes",()=>{
  test("upgrade default is direct, independent of ambient proxy credentials",()=>{
    expect(selectNetworkRoute(target,"updates",defaults,{HTTPS_PROXY:"http://env.example:9000"},system)).toEqual({source:"direct"});
    expect(parseNetworkSettings({}).mode).toBe("direct");
  });
  test("auto chooses configured, manual Windows, env, and opt-in direct in that order",()=>{
    const env={HTTPS_PROXY:"http://environment.example:9000"};
    const auto={...defaults,mode:"auto" as const};
    expect(selectNetworkRoute(target,"updates",{...auto,proxyUrl:"https://custom.example:5443"},env,system).proxy?.origin).toBe("https://custom.example:5443");
    expect(selectNetworkRoute(target,"updates",auto,env,system).proxy?.origin).toBe("http://manual.example:8443");
    expect(selectNetworkRoute(target,"updates",auto,env).source).toBe("env");
    expect(()=>selectNetworkRoute(target,"updates",auto,{})).toThrow(/未回退直连/);
    expect(selectNetworkRoute(target,"updates",{...auto,directFallback:true},{}).source).toBe("direct");
  });
  test("environment respects protocol, lowercase priority, NO_PROXY and ALL_PROXY",()=>{
    const settings={...defaults,mode:"env" as const};
    const env={HTTP_PROXY:"http://http.example:8080",HTTPS_PROXY:"http://https.example:8080",
      https_proxy:"http://lowercase.example:8080",NO_PROXY:".direct.example:443,10.0.1.2"};
    expect(selectNetworkRoute(target,"models",settings,env).proxy?.hostname).toBe("lowercase.example");
    expect(selectNetworkRoute(new URL("http://service.example"),"models",settings,env).proxy?.hostname).toBe("http.example");
    expect(selectNetworkRoute(new URL("https://x.direct.example"),"models",settings,env).source).toBe("bypass");
    expect(selectNetworkRoute(target,"models",settings,{ALL_PROXY:"http://all.example:9000"}).proxy?.hostname).toBe("all.example");
    expect(matchesBypass(new URL("https://notdirect.example"),".direct.example")).toBe(false);
    expect(matchesBypass(new URL("https://[fe80::1]:1443"),"[fe80::1]:1443")).toBe(true);
  });
  test("manual Windows rules and scopes keep loopback and LAN Ollama direct",()=>{
    const settings={...defaults,mode:"system" as const};
    expect(loopback("127.4.2.1")).toBe(true);
    for(const address of ["http://127.0.0.1","http://[::1]","http://10.1.2.3","http://192.168.1.1","http://[fd00::1]","http://ollama.local"]){
      expect(selectNetworkRoute(new URL(address),"models",settings,{},system,true).source).toBe("bypass");
    }
    expect(selectNetworkRoute(new URL("https://one.internal.example"),"models",settings,{},system).source).toBe("bypass");
    expect(selectNetworkRoute(new URL("http://192.168.1.1"),"models",{...settings,proxyLanModels:true},{},system,true).source).toBe("system");
    expect(selectNetworkRoute(target,"mcp",settings,{},system).source).toBe("direct");
  });
  test("invalid explicit settings cannot leak authenticated URLs or trigger fallback",()=>{
    expect(()=>parseNetworkSettings({mode:"custom",proxyUrl:"http://host/path"})).toThrow();
    expect(()=>parseNetworkSettings({mode:"custom",proxyUrl:"http://secret@proxy.example:80"})).toThrow();
    expect(()=>selectNetworkRoute(target,"updates",{...defaults,mode:"system"}, {HTTPS_PROXY:"http://env.example:80"})).toThrow();
  });
  test("browser and project tool settings require their own opt-ins and preserve loopback bypass",()=>{
    const settings=parseNetworkSettings({mode:"custom",proxyUrl:"http://proxy.example:8080",
      toolProjects:["proj_1","proj_1"],scopes:{websites:true}});
    expect(settings.toolProjects).toEqual(["proj_1"]);
    expect(selectNetworkRoute(target,"projectTools",settings,{}).source).toBe("direct");
    expect(selectNetworkRoute(target,"websites",settings,{}).source).toBe("custom");
    expect(selectNetworkRoute(new URL("http://127.0.0.1:11435"),"websites",settings,{}).source).toBe("bypass");
    expect(()=>parseNetworkSettings({toolProjects:["../another-project"]})).toThrow();
  });
});
