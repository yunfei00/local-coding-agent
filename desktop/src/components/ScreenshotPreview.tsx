import {useState} from "react";

export function ScreenshotPreview({path}: {path: string}) {
  const [source, setSource] = useState("");
  const [error, setError] = useState("");
  return <div className="screenshot-preview">
    <button onClick={() => {if (source) {setSource(""); return;} setError(""); void window.localAgent.previewScreenshot(path).then(setSource).catch(cause => setError(String(cause)));}}>{source ? "收起截图" : "查看本地截图"}</button>
    {error ? <p role="alert">{error}</p> : null}
    {source ? <img src={source} alt="已授权并遮盖敏感信息的本地截图" style={{maxWidth:"100%",maxHeight:500,objectFit:"contain"}} /> : null}
  </div>;
}
