export type StoredMcpServer={
 id:string;name:string;transport:string;command?:string|null;args?:string[];url?:string|null;
 env?:Record<string,string>;secret_env_keys?:string[];enabled:boolean;trusted:boolean;timeout_seconds:number;
};
type Timeout={startup:number;catalog:number;execution:number};
export type NativeMcpServer=({type:"local";command:string[];environment:Record<string,string>}|{type:"remote";url:string;headers:Record<string,string>;oauth:false})&{timeout:Timeout;codemode:false;pool:false};
export type NativeMcpConfig={servers:Record<string,NativeMcpServer>};
export function buildNativeMcpConfig(rows:readonly StoredMcpServer[],secrets:Record<string,Record<string,string>>,environment:Record<string,string|undefined>={}):NativeMcpConfig{
 const servers:Record<string,NativeMcpServer>=Object.create(null);
 for(const row of rows){
  if(!row.enabled||!row.trusted)continue;
  if(!/^mcp_[a-zA-Z0-9_-]{1,80}$/.test(row.id)||Object.hasOwn(servers,row.id))throw new Error("无效或重复 MCP ID");
  if(!Number.isFinite(row.timeout_seconds)||row.timeout_seconds<=0||row.timeout_seconds>300)throw new Error("无效 MCP 超时");
  const ms=Math.max(1,Math.round(row.timeout_seconds*1000));
  const common={timeout:{startup:ms,catalog:ms,execution:ms},codemode:false as const,pool:false as const};
  const values:Record<string,string>=Object.create(null);
  for(const [key,value] of Object.entries(row.env??{})){
   values[key]=value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,(_,name:string)=>{
    const resolved=environment[name];if(resolved===undefined)throw new Error("MCP 环境变量缺失："+name);return resolved;
   });
  }
  for(const key of row.secret_env_keys??[]){
   const value=secrets[row.id]?.[key]??environment[key];
   if(!value)throw new Error("MCP 凭据未配置："+key);
   values[key]=value;
  }
  if(row.transport==="stdio"){
   if(!row.command?.trim()||row.command.includes("\0"))throw new Error("无效 MCP 命令");
   servers[row.id]={...common,type:"local",command:[row.command,...(row.args??[])],environment:values};
  }else if(row.transport==="streamable_http"){
   const url=new URL(row.url??"");
   if(url.username||url.password||url.hash||!(url.protocol==="https:"||(url.protocol==="http:"&&["localhost","127.0.0.1","[::1]"].includes(url.hostname))))throw new Error("MCP 远程连接要求 HTTPS 或本地 HTTP");
   for(const key of url.searchParams.keys())if(/authorization|token|secret|password|credential|api.?key/i.test(key))throw new Error("MCP URL 不允许凭据");
   for(const [key,value] of Object.entries(values))if(!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key)||/[\r\n]/.test(value))throw new Error("无效 MCP HTTP 请求头");
   servers[row.id]={...common,type:"remote",url:url.href,headers:values,oauth:false};
  }else throw new Error("不支持的 MCP 传输");
 }
 return {servers};
}
