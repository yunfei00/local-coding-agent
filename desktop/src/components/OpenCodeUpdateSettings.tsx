import {useEffect, useState} from "react";

export function OpenCodeUpdateSettings() {
  const [current,setCurrent]=useState("");
  const [latest,setLatest]=useState<string|null>(null);
  const [message,setMessage]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  useEffect(()=>{
    let mounted=true;
    void window.localAgent.getEngineStatus?.().then(status=>{
      if (mounted) setCurrent(status.engines.find(engine=>engine.id==="opencode")?.version ?? "");
    }).catch(()=>{});
    return ()=>{mounted=false;};
  },[]);

  async function action(kind:"check"|"install"|"restore") {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      if (kind==="check") {
        const result=await window.localAgent.checkOpenCodeUpdate();
        setCurrent(result.current);
        setLatest(result.latest);
        setMessage(result.latest ? `发现 ${result.latest}` : "当前已是可用版本");
      } else {
        const result=kind==="install" ? await window.localAgent.installOpenCodeUpdate() : await window.localAgent.restoreBundledOpenCode();
        setCurrent(result.current);
        setLatest(null);
        setMessage(kind==="install" ? "运行时已更新" : "已恢复内置版本");
      }
    } catch (error) { setError(String(error)); }
    finally { setBusy(false); }
  }

  return <section className="about-card" aria-labelledby="opencode-runtime-title">
    <header className="about-card-header">
      <h3 id="opencode-runtime-title">OpenCode 运行时</h3>
      {current && <span className="about-version">{current}</span>}
    </header>
    <p>单独检查和管理 Agent 的执行引擎。</p>
    <div className="about-actions">
      <button type="button" disabled={busy} onClick={()=>void action("check")}>检查引擎更新</button>
      {latest && <button type="button" disabled={busy} onClick={()=>void action("install")}>校验并升级 {latest}</button>}
    </div>
    <details className="about-details">
      <summary>运行时维护</summary>
      <button type="button" disabled={busy} onClick={()=>void action("restore")}>回到内置版本</button>
    </details>
    {message ? <p role="status">{message}</p> : null}
    {error && <p role="alert">{error}</p>}
  </section>;
}
