import {useEffect,useState,type FormEvent} from "react";
import type {NetworkScope,NetworkSettings as Settings} from "../../electron/networkPolicy";

const modes={direct:"直接连接",auto:"自动检测",custom:"自定义代理",system:"Windows 系统手动代理",env:"环境变量代理"};
const scopes:Record<NetworkScope,string>={updates:"应用与 OpenCode 更新",models:"模型请求",skills:"GitHub Skills",mcp:"应用发起的 MCP 发现",scripts:"已授权的脚本",websites:"受管网站浏览器",projectTools:"已授权工程的 OpenCode 外部工具"};
const sources:Record<string,string>={direct:"直连",bypass:"排除规则直连",custom:"自定义",system:"Windows 系统",env:"环境变量"};
type Saved=Awaited<ReturnType<Window["localAgent"]["getNetworkSettings"]>>;
type Result=Awaited<ReturnType<Window["localAgent"]["testNetworkSettings"]>>;

export function NetworkSettings({projectId}:{projectId?:string}){
  const [value,setValue]=useState<Saved|null>(null);
  const [secret,setSecret]=useState("");
  const [action,setAction]=useState<"keep"|"set"|"clear">("keep");
  const [profiles,setProfiles]=useState<{id:string;label:string}[]>([]);
  const [profile,setProfile]=useState("");
  const [result,setResult]=useState<Result>();
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  useEffect(()=>{
    void window.localAgent.getNetworkSettings().then(setValue).catch(error=>setMessage(String(error)));
    void window.localAgent.taskRequest("","task.catalog.get",{}).then(event=>{
      const catalog=event.payload?.catalog as {profiles?:{model_profile_id:string;display_name:string}[]}|undefined;
      setProfiles(catalog?.profiles?.map(item=>({id:item.model_profile_id,label:item.display_name}))??[]);
    }).catch(()=>{});
  },[]);
  const set=<K extends keyof Settings>(key:K,next:Settings[K])=>setValue(old=>old&&{...old,[key]:next});
  const perform=async(operation:()=>Promise<void>)=>{
    setBusy(true);setMessage("");
    try{await operation();}catch(error){setMessage(String(error));}finally{setBusy(false);}
  };
  const saved=async(reset=false)=>{
    if(!value&&!reset)return;
    setValue(await window.localAgent.saveNetworkSettings(reset?{}:value!,reset?"clear":action,secret));
    setSecret("");setAction("keep");setResult(undefined);setMessage("网络设置已保存");
  };
  const submit=(event:FormEvent)=>{event.preventDefault();void perform(()=>saved());};
  return <section className="settings-section">
    <h2>网络与代理</h2>
    {value&&<form className="scheduler-form" onSubmit={submit}>
      <label>连接模式<select value={value.mode} onChange={e=>set("mode",e.target.value as Settings["mode"])}>
        {Object.entries(modes).map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>代理地址及端口<input placeholder="http://proxy.example.com:8080" value={value.proxyUrl} onChange={e=>set("proxyUrl",e.target.value)}/></label>
      <label>认证<select value={value.auth} onChange={e=>set("auth",e.target.value as Settings["auth"])}>
        <option value="none">无认证</option><option value="auto">自动认证</option><option value="basic">Basic</option><option value="ntlm">NTLM / Windows 集成认证</option>
      </select></label>
      <label>用户名<input value={value.username} onChange={e=>set("username",e.target.value)} autoComplete="off"/></label>
      <label>Windows 域（可选）<input value={value.domain} onChange={e=>set("domain",e.target.value)}/></label>
      <label>代理密码<input type="password" value={secret} placeholder={value.passwordConfigured?"已保存于系统保护存储":""}
        onChange={e=>{setSecret(e.target.value);setAction(e.target.value?"set":"keep");}} autoComplete="new-password"/></label>
      <button type="button" onClick={()=>{setSecret("");setAction("clear");}}>{action==="clear"?"保存时清除密码":"清除已存密码"}</button>
      <label>NO_PROXY 排除规则<input placeholder=".example.com,10.0.0.2,localhost" value={value.bypass} onChange={e=>set("bypass",e.target.value)}/></label>
      <label>额外 PEM CA 文件<input value={value.customCa} onChange={e=>set("customCa",e.target.value)}/></label>
      <label>连接超时（秒）<input type="number" min={2} max={120} value={value.connectSeconds} onChange={e=>set("connectSeconds",e.target.valueAsNumber)}/></label>
      <label>下载空闲超时（秒）<input type="number" min={5} max={300} value={value.idleSeconds} onChange={e=>set("idleSeconds",e.target.valueAsNumber)}/></label>
      <label>下载总超时（秒）<input type="number" min={30} max={3600} value={value.downloadSeconds} onChange={e=>set("downloadSeconds",e.target.valueAsNumber)}/></label>
      <label><input type="checkbox" checked={value.directFallback} onChange={e=>set("directFallback",e.target.checked)}/>无候选代理时允许自动模式直连</label>
      <label><input type="checkbox" checked={value.proxyLanModels} onChange={e=>set("proxyLanModels",e.target.checked)}/>局域网 Ollama 使用代理</label>
      <fieldset className="scheduler-wide"><legend>应用代理作用范围</legend>
        {Object.entries(scopes).map(([scope,label])=><label key={scope}><input type="checkbox" checked={value.scopes[scope as NetworkScope]}
          onChange={e=>set("scopes",{...value.scopes,[scope]:e.target.checked})}/>{label}</label>)}
      </fieldset>
      {projectId&&<label><input type="checkbox" checked={value.toolProjects.includes(projectId)}
        onChange={e=>set("toolProjects",e.target.checked?[...value.toolProjects,projectId]:value.toolProjects.filter(id=>id!==projectId))}/>
        授权当前工程的 OpenCode 外部命令继承无认证代理地址</label>}
      <p className="scheduler-wide settings-hint">定时脚本和工程外部工具仅继承无认证代理地址。受管浏览器使用 Windows 信任证书库。</p>
      <button type="submit" disabled={busy}>保存网络设置</button>
    </form>}
    <button type="button" disabled={busy} onClick={()=>void perform(()=>saved(true))}>恢复网络默认设置</button>
    {value&&<div className="settings-inline-actions">
      <label>测试模型端点<select value={profile} onChange={e=>setProfile(e.target.value)}><option value="">仅测试 GitHub</option>
        {profiles.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
      <button type="button" disabled={busy} onClick={()=>void perform(async()=>setResult(await window.localAgent.testNetworkSettings(profile||undefined)))}>测试已保存的网络设置</button>
    </div>}
    {message&&<p role="status">{message}</p>}
    {result&&<dl>{Object.entries(result).map(([key,test])=><div key={key}>
      <dt>{{github_api:"GitHub API",github_release:"GitHub Release 资源",model:"模型端点"}[key]}</dt>
      <dd>{test.status?("HTTP "+test.status):"未连接"} · {sources[test.source??""]??"路由不可用"} · {test.auth??"—"}
        {test.tls?" · TLS 已验证":""}{typeof test.elapsed_ms==="number"?" · "+test.elapsed_ms+" ms":""}{test.error?" · "+test.error:""}</dd>
    </div>)}</dl>}
  </section>;
}
