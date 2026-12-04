import {isIP} from "node:net";

export type NetworkScope="updates"|"models"|"skills"|"mcp"|"scripts"|"websites"|"projectTools";
export type NetworkSettings={
  mode:"direct"|"auto"|"custom"|"system"|"env";
  proxyUrl:string; auth:"none"|"auto"|"basic"|"ntlm"; username:string; domain:string;
  bypass:string; directFallback:boolean; customCa:string; connectSeconds:number;
  idleSeconds:number; downloadSeconds:number; proxyLanModels:boolean;
  toolProjects:string[];
  scopes:Record<NetworkScope,boolean>;
};
export const defaultNetworkSettings:NetworkSettings={
  mode:"direct",proxyUrl:"",auth:"none",username:"",domain:"",bypass:"",
  directFallback:false,customCa:"",connectSeconds:15,idleSeconds:60,downloadSeconds:900,
  proxyLanModels:false,toolProjects:[],scopes:{updates:true,models:true,skills:true,mcp:false,scripts:false,websites:false,projectTools:false},
};

type WindowsProxy={enabled:boolean;server:string;bypass:string};
export type NetworkRoute={source:"direct"|"bypass"|"custom"|"system"|"env";proxy?:URL};

export function parseProxy(value:string,allowCredentials=false) {
  const url=new URL(value.includes("://")?value:"http://"+value);
  if(!["http:","https:"].includes(url.protocol)||!url.hostname||url.pathname!=="/"||url.search||url.hash||
    ((!allowCredentials)&&(url.username||url.password))) throw new Error("代理地址必须为 HTTP(S) 主机和端口，凭据请单独配置");
  if(url.username||url.password) {
    try{decodeURIComponent(url.username);decodeURIComponent(url.password);}catch{throw new Error("代理凭据编码无效");}
  }
  return url;
}

export function parseNetworkSettings(input:unknown):NetworkSettings {
  const data={...defaultNetworkSettings,...input as Partial<NetworkSettings>};
  if(!["direct","auto","custom","system","env"].includes(data.mode)||
     !["none","auto","basic","ntlm"].includes(data.auth)) throw new Error("无效代理模式或认证方式");
  for(const key of ["proxyUrl","username","domain","bypass","customCa"] as const)
    if(typeof data[key]!=="string"||data[key].length>2000||/[\x00-\x1f\x7f]/.test(data[key])) throw new Error("无效代理设置");
  if(data.proxyUrl) data.proxyUrl=parseProxy(data.proxyUrl.trim()).origin;
  if(data.mode==="custom"&&!data.proxyUrl) throw new Error("自定义模式需要代理地址");
  if(data.auth==="basic"&&(!data.proxyUrl||!data.username||data.username.includes(":"))) throw new Error("Basic 认证需要明确的代理地址和用户名");
  for(const [field,low,high] of [["connectSeconds",2,120],["idleSeconds",5,300],["downloadSeconds",30,3600]] as const)
    if(!Number.isInteger(data[field])||data[field]<low||data[field]>high) throw new Error("无效网络超时配置");
  if(typeof data.directFallback!=="boolean"||typeof data.proxyLanModels!=="boolean") throw new Error("无效代理开关");
  if(!Array.isArray(data.toolProjects)||data.toolProjects.length>200||
    data.toolProjects.some(id=>typeof id!=="string"||!/^[A-Za-z0-9_-]{1,120}$/.test(id))) throw new Error("无效工程代理授权");
  const scopes={...defaultNetworkSettings.scopes,...data.scopes};
  for(const key of Object.keys(defaultNetworkSettings.scopes) as NetworkScope[])
    if(typeof scopes[key]!=="boolean") throw new Error("无效代理作用范围");
  return {mode:data.mode,proxyUrl:data.proxyUrl,auth:data.auth,username:data.username,domain:data.domain,bypass:data.bypass,
    directFallback:data.directFallback,customCa:data.customCa,connectSeconds:data.connectSeconds,idleSeconds:data.idleSeconds,
    downloadSeconds:data.downloadSeconds,proxyLanModels:data.proxyLanModels,toolProjects:[...new Set(data.toolProjects)],scopes};
}

const host=(value:string)=>value.toLowerCase().replace(/^\[|\]$/g,"").replace(/\.$/,"");
export function loopback(value:string) {
  const name=host(value);
  return name==="localhost"||name.endsWith(".localhost")||name==="::1"||/^127\./.test(name)&&isIP(name)===4||
    /^::ffff:7f[0-9a-f]{2}:/.test(name);
}
export function privateHost(value:string) {
  const name=host(value);
  if(isIP(name)===4){
    const [first,second]=name.split(".").map(Number);
    return first===10||first===172&&second>=16&&second<=31||first===192&&second===168||first===169&&second===254;
  }
  if(isIP(name)===6)return /^(?:f[cd]|fe[89ab]|::ffff:(?:a[0-9a-f]{2}|ac1[0-9a-f]|c0a8):)/i.test(name);
  return !name.includes(".")||name.endsWith(".local");
}
export function matchesBypass(url:URL,rules:string) {
  const hostname=host(url.hostname);
  const port=url.port||(url.protocol==="https:"?"443":"80");
  return rules.split(/[;,\s]+/).some(pattern=>{
    pattern=pattern.trim().toLowerCase();
    if(pattern==="*") return true;
    if(pattern==="<local>") return !hostname.includes(".")&&!isIP(hostname);
    if(!pattern || /[/?#]/.test(pattern)) return false;
    const target=/^(\[[0-9a-f:]+\]|[^:]+)(?::(\d+))?$/.exec(pattern);
    const [name,rulePort]=target?[target[1],target[2]]:[pattern,undefined];
    if(rulePort&&rulePort!==port)return false;
    const normalized=host(name.replace(/^\*?\./,""));
    if(!normalized || normalized.includes("*"))return false;
    return hostname===normalized || !isIP(normalized)&&hostname.endsWith("."+normalized);
  });
}

const envValue=(env:NodeJS.ProcessEnv,name:string)=>{
  if(Object.hasOwn(env,name.toLowerCase()))return env[name.toLowerCase()]||"";
  return env[name]??Object.entries(env).find(([key])=>key.toUpperCase()===name)?.[1]??"";
};
function systemEndpoint(settings:WindowsProxy|undefined,protocol:string) {
  if(!settings?.enabled||!settings.server)return "";
  if(!settings.server.includes("="))return settings.server;
  for(const rule of settings.server.split(";")){
    const [key,value]=rule.split("=");
    if(key.trim().toLowerCase()+":"===protocol && value?.trim())return value.trim();
  }
  return "";
}

export function selectNetworkRoute(url:URL,scope:NetworkScope,settings:NetworkSettings,
    env:NodeJS.ProcessEnv,windows?:WindowsProxy,ollama=false):NetworkRoute {
  if(!["http:","https:"].includes(url.protocol)||url.username||url.password)throw new Error("不支持的网络目标");
  if(loopback(url.hostname) || (ollama&&!settings.proxyLanModels&&privateHost(url.hostname)))return {source:"bypass"};
  if(!settings.scopes[scope]||settings.mode==="direct")return {source:"direct"};
  if(matchesBypass(url,settings.bypass))return {source:"bypass"};
  const {mode}=settings;
  if((mode==="auto"||mode==="custom")&&settings.proxyUrl)return {source:"custom",proxy:parseProxy(settings.proxyUrl)};
  if(mode==="auto"||mode==="system"){
    if(windows?.enabled&&matchesBypass(url,windows.bypass))return {source:"bypass"};
    const system=systemEndpoint(windows,url.protocol);
    if(system)return {source:"system",proxy:parseProxy(system)};
  }
  if(mode==="auto"||mode==="env"){
    if(matchesBypass(url,envValue(env,"NO_PROXY")))return {source:"bypass"};
    const variable=envValue(env,url.protocol==="https:"?"HTTPS_PROXY":"HTTP_PROXY")||envValue(env,"ALL_PROXY");
    if(variable)return {source:"env",proxy:parseProxy(variable,true)};
  }
  if(mode==="auto"&&settings.directFallback)return {source:"direct"};
  throw new Error("当前模式没有可用代理，未回退直连");
}
