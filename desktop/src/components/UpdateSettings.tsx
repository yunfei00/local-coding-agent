import {useEffect,useState} from 'react';
import type {UpdateState} from '../../electron/updateManager';

const labels:Record<UpdateState['state'],string>={IDLE:'尚未检查',CHECKING:'正在检查',UP_TO_DATE:'已是最新版本',AVAILABLE:'发现新版本',DOWNLOADING:'正在下载',VERIFYING:'正在校验 SHA256',READY_TO_INSTALL:'已下载并通过校验',ERROR:'更新失败',CANCELLED:'已取消下载'};
export function UpdateSettings(){
 const [status,setStatus]=useState<UpdateState|null>(null),[error,setError]=useState(''),[later,setLater]=useState(false);
 useEffect(()=>{if(!window.localAgent.getUpdateState)return;void window.localAgent.getUpdateState().then(setStatus).catch(e=>setError(String(e)));return window.localAgent.onUpdateState(setStatus);},[]);
 const act=async(fn:()=>Promise<unknown>)=>{setError('');setLater(false);try{await fn();}catch(e){setError(String(e));}finally{if(window.localAgent.getUpdateState)void window.localAgent.getUpdateState().then(setStatus).catch(()=>{});}};
 const state=status?.state;
 const busy=state==='CHECKING'||state==='DOWNLOADING'||state==='VERIFYING';
 const ready=state==='READY_TO_INSTALL';
 const retry=state==='CANCELLED'||(state==='ERROR'&&Boolean(status?.version));
 const canDownload=state==='AVAILABLE'||retry;
 return <section className="about-card about-update" aria-labelledby="software-update-title">
   <header className="about-card-header">
     <div>
       <h3 id="software-update-title">软件更新</h3>
       <p>Local Coding Agent · {status?.platform || window.localAgent.platform}{status?.portable ? ' · 便携版' : ''}</p>
     </div>
     {status?.current_version && <span className="about-version">v{status.current_version}</span>}
   </header>
   <div className="about-update-status">
     <strong role="status">{state ? labels[state] : '正在读取版本'}</strong>
     {status?.version && status.version!==status.current_version && <span>v{status.version}</span>}
   </div>
   {state==='DOWNLOADING' && status && <div className="about-download">
     <progress aria-label="更新下载进度" value={status.total ? status.bytes : undefined} max={status.total}/>
     <small>{(status.bytes/1048576).toFixed(1)} MB{status.total ? ` / ${(status.total/1048576).toFixed(1)} MB` : ''}
       {status.bytes_per_second ? ` · ${(status.bytes_per_second/1024).toFixed(0)} KiB/s` : ''}</small>
   </div>}
   {ready && !later && <p>{status?.message || '关闭软件后手动安装。'}</p>}
   {(error || status?.error) && <p role="alert">{error || status?.error}</p>}
   <div className="about-actions">
     {canDownload && <button type="button" className="about-primary" onClick={()=>void act(()=>window.localAgent.downloadUpdate())}>
       {retry ? '重新下载' : '下载更新'}
     </button>}
     {!ready && state!=='DOWNLOADING' && <button type="button" className={canDownload ? undefined : 'about-primary'} disabled={busy}
       onClick={()=>void act(()=>window.localAgent.checkForUpdates())}>{state==='CHECKING' ? '正在检查…' : '检查更新'}</button>}
     {state==='DOWNLOADING' && <button type="button" onClick={()=>void act(()=>window.localAgent.cancelUpdateDownload())}>取消下载</button>}
     {ready && <>
       <button type="button" className="about-primary" onClick={()=>void act(()=>window.localAgent.openUpdatePackage())}>
         {status?.portable ? '打开便携包' : '打开安装包'}
       </button>
       <button type="button" onClick={()=>void act(()=>window.localAgent.openUpdateFolder())}>打开所在文件夹</button>
       {!later && <button type="button" onClick={()=>setLater(true)}>稍后安装</button>}
     </>}
   </div>
   <details className="about-details">
     <summary>版本说明与更新来源</summary>
     <p>更新来自 GitHub Releases。下载包经过 SHA256 校验后可手动安装。</p>
     <p>{status?.source || 'https://github.com/yunfei00/local-coding-agent/releases'}</p>
     {status?.notes && <pre>{status.notes}</pre>}
     {status?.sha256 && <p>SHA256 {status.sha256}</p>}
   </details>
 </section>;
}
