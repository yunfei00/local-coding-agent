import {useEffect,useState} from "react";
import type {GitHubIdentity} from "../../electron/githubAccount";
import type {Catalog,MarketEntry} from "../../electron/pluginMarket";
import type {PluginInfo} from "../../electron/pluginLibrary";
import {explain} from "./PersonalChat";
import {Modal} from "./Modal";
import {Search} from "./Management";
import {Icon} from "./Icon";

type Status={account?:GitHubIdentity;cli:boolean;configured:boolean};
type Device={key:string;code:string;expires:number};
function AccountDialog({state,close,refresh,choose}:{
  state:Status;close:()=>void;refresh:()=>Promise<void>;choose:(repo:string)=>void;
}){
  const api=window.localAgent.github;
  const [client,setClient]=useState("");
  const [device,setDevice]=useState<Device>();
  const [error,warn]=useState("");
  const [repos,list]=useState<string[]>();
  const [busy,wait]=useState(false);
  const account=state.account;
  async function attempt(action:()=>Promise<void>){
    wait(true);warn("");
    try{await action();}
    catch(e){warn(explain(e));}
    finally{wait(false);}
  }
  useEffect(()=>{
    if(!device)return;
    let alive=true;
    const timer=setInterval(async()=>{
      try{
        const result=await api("poll",device.key);
        if(result&&alive){clearInterval(timer);setDevice(undefined);await refresh();}
      }catch(e){if(alive){warn(explain(e));setDevice(undefined);}}
    },1500);
    return ()=>{alive=false;clearInterval(timer);void api("cancel",device.key);};
  },[device]);
  const external=(where:"device"|"register"|"manage")=>void attempt(async()=>{await api(where);});
  return <Modal className="personal-dialog github-dialog" title="连接 GitHub" onClose={close} busy={busy}>
    {account?<><div><h3>@{account.login}</h3>
      <p>{account.mode==="cli"?"通过本机 GitHub CLI 连接":"已通过 GitHub 设备码授权"} · 仅读取公开资料和公开仓库。</p></div>
      <button className="primary" disabled={busy} onClick={()=>void attempt(async()=>list(await api("repositories")))}>选择我的公开仓库</button>
      {repos&&<div className="nav-results">
        <p>最近更新的公开仓库。仅含市场清单的仓库可以加载。</p>
        {!repos.length&&<p>暂无公开仓库</p>}
        {repos.map(repo=><button key={repo} onClick={()=>choose(repo)}><Icon name="folder"/>{repo}</button>)}
      </div>}
      <p>断开会清除本应用的连接记录，不会退出系统中的 GitHub CLI。设备码授权还可在 GitHub 账号设置中撤销。</p>
      <footer><button onClick={()=>external("manage")}>管理 GitHub 授权</button>
        <button disabled={busy} className="danger" onClick={()=>void attempt(async()=>{
          await api("disconnect");list(undefined);await refresh();close();
        })}>断开连接</button></footer>
    </>:device?<><p>请在 GitHub 输入下方的一次性设备码，再核对应用名称。不要向他人转发此码。</p>
      <strong className="device-code">{device.code}</strong>
      <p role="status">等待 GitHub 确认，到期时间 {new Date(device.expires).toLocaleTimeString()}。</p>
      <footer><button onClick={close}>取消授权</button>
        <button onClick={()=>void window.localAgent.copyText(device.code)}>复制设备码</button>
        <button className="primary" onClick={()=>external("device")}>打开 GitHub</button></footer>
    </>:<>
      <p>浏览公开市场无需登录。连接后可选择自己的公开仓库作为市场来源。应用不申请仓库写入权限。</p>
      {state.cli&&<button className="primary" disabled={busy} onClick={()=>void attempt(async()=>{
        await api("cli");await refresh();
      })}>使用本机 GitHub CLI 账号</button>}
      <h3>浏览器设备码授权</h3>
      {!state.configured&&<>
        <label>OAuth App 的公开 Client ID<input placeholder="请勿输入令牌或 Client Secret" autoComplete="off" maxLength={20}
          value={client} onChange={e=>setClient(e.target.value.trim())}/></label>
        <p>需要在 GitHub OAuth App 中启用 Device Flow。只使用你信任的应用。</p>
      </>}
      <footer>{!state.configured&&<button onClick={()=>external("register")}>注册 OAuth App</button>}
        <button className="primary" disabled={busy||(!state.configured&&!client)} onClick={()=>void attempt(async()=>{
          setDevice(await api("begin",client));
        })}>获取设备码</button></footer>
    </>}
    {busy&&<p role="status">正在连接…</p>}{error&&<p role="alert">{error}</p>}
  </Modal>;
}

const defaultRepo="openai/plugins";
const titles=new Map([
  ["build-web-apps","网页应用开发"],["build-web-data-visualization","网页数据可视化"],
  ["codex-security","代码安全审查"],["product-design","产品设计"],["data-analytics","数据分析"],
  ["creative-production","创意制作"],["public-equity-investing","股票研究"]
]);
export function GitHubConnection({choose}:{choose:(value:string)=>void}){
  const [state,set]=useState<Status>({cli:false,configured:false});
  const [open,show]=useState(false);
  const [error,warn]=useState("");
  async function refresh(){set(await window.localAgent.github("status"));warn("");}
  useEffect(()=>{void refresh().catch(e=>warn(explain(e)));},[]);
  return <>
    <button onClick={()=>show(true)}><Icon name="branch"/>{state.account?"@"+state.account.login:"连接 GitHub"}</button>
    {open&&<AccountDialog state={state} close={()=>show(false)} refresh={refresh} choose={repo=>{show(false);choose(repo);}}/>}
    {error&&<p role="alert">{error}</p>}
  </>;
}
export function OnlineMarket({source,items,installed}:{
  source:string;items:PluginInfo[];installed:(value:PluginInfo[])=>void;
}){
  const [repo,input]=useState(source||localStorage.getItem("plugin-market-repo")||defaultRepo);
  const [catalog,set]=useState<Catalog>();
  const [query,search]=useState("");
  const [only,filter]=useState(true);
  const [entry,select]=useState<MarketEntry>();
  const [ids,pick]=useState<string[]>([]);
  const [busy,wait]=useState(false);
  const [error,warn]=useState("");
  const [notice,notify]=useState("");
  async function load(){
    if(busy)return;
    set(undefined);warn("");wait(true);notify("");search("");
    try{
      const result=await window.localAgent.market(repo.trim());
      set(result);localStorage.setItem("plugin-market-repo",result.repo);
      filter(result.entries.some(row=>!row.reason));
    }catch(e){warn(explain(e));}finally{wait(false);}
  }
  async function install(){
    if(!entry||!catalog||busy)return;
    wait(true);warn("");
    try{
      installed(await window.localAgent.installMarket({repo:catalog.repo,revision:catalog.revision,name:entry.name,skills:ids}));
      notify(entry.name+" 已安装。请在「已安装」中确认来源并启用。");select(undefined);
    }catch(e){warn(explain(e));}finally{wait(false);}
  }
  const title=(name:string)=>catalog?.repo===defaultRepo?titles.get(name):undefined;
  const rows=catalog?.entries.filter(p=>(!only||!p.reason)&&[p.name,title(p.name),p.category,...p.skills].join(" ").toLowerCase().includes(query.toLowerCase().trim()));
  return <>
    <form className="personal-box market-source" onSubmit={e=>{e.preventDefault();void load();}}>
      <div className="personal-bar"><h2>GitHub 公开市场</h2>
        {repo!==defaultRepo&&<button type="button" disabled={busy} className="subtle" onClick={()=>{input(defaultRepo);set(undefined);warn("");}}>恢复默认来源</button>}</div>
      <div className="personal-bar"><input aria-label="市场仓库" value={repo} placeholder="owner/repo" disabled={busy}
        onChange={e=>{input(e.target.value);set(undefined);notify("");warn("");}}/>
        <button className="primary" disabled={busy||!repo.trim()}>{busy&&!entry?"正在加载…":catalog?"刷新市场":"加载市场"}</button>
      </div>
      <small>{catalog?catalog.repo+" · "+catalog.revision.slice(0,12)+" · "+catalog.entries.length+" 个条目":
        "仓库须包含 .agents/plugins/marketplace.json。只安装可独立使用的技能，云端连接器需原服务支持。"}</small>
    </form>
    {!entry&&error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {rows&&<><div className="personal-bar">
      <button aria-pressed={only} onClick={()=>filter(true)}>可安装</button>
      <button aria-pressed={!only} onClick={()=>filter(false)}>全部条目</button>
      <Search label="搜索市场或技能" value={query} change={search}/>
    </div>
    {!rows.length&&<p>没有匹配的条目，请更换关键词或查看全部条目。</p>}
    <div className="space-grid">{rows.map(row=>{
      const exists=items.some(p=>p.name===row.name);
      return <article key={row.name} className="space-card">
        <div className="personal-bar"><Icon name="plugin"/><strong>{title(row.name)||row.name}</strong></div>
        {title(row.name)&&<small>{row.name}</small>}
        <span>{row.skills.join(" · ")||row.category}</span>
        <footer><small>{row.reason||row.skills.length+" 个技能"}</small>
          {!row.reason&&<button disabled={exists||busy} onClick={()=>{select(row);pick(row.skills.length>16?[]:row.skills);warn("");}}>
            {exists?"已存在":"选择技能"}</button>}</footer>
      </article>;
    })}</div></>}
    {entry&&catalog&&<Modal className="personal-dialog market-confirm" title={"安装 "+entry.name} busy={busy} onClose={()=>{select(undefined);warn("");}}>
      <p>来自 {catalog.repo}，提交 {catalog.revision}。仅下载所选技能及其附属文件，包含的脚本不会自动运行。请先确认来源可信。</p>
      <div className="market-skills">{entry.skills.map(name=><label key={name}>
        <input type="checkbox" checked={ids.includes(name)} disabled={busy||(!ids.includes(name)&&ids.length>=16)}
          onChange={e=>pick(e.target.checked?[...ids,name]:ids.filter(item=>item!==name))}/>{name}
      </label>)}</div>
      {error&&<p role="alert">{error}</p>}
      <footer><small>已选 {ids.length} / 16</small>
        <button disabled={busy} onClick={()=>pick([])}>清空选择</button>
        <button className="primary" disabled={!ids.length||busy} onClick={()=>void install()}>{busy?"下载并校验中…":"确认安装"}</button>
      </footer>
    </Modal>}
  </>;
}
