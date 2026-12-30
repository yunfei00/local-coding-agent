import {useEffect, useRef, useState} from "react";
import {Modal} from "./Modal";

export function RenameThreadDialog({title, onSave, onClose}: {
  title:string; onSave:(title:string) => Promise<void>; onClose:() => void;
}) {
  const [value, setValue] = useState(title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {input.current?.select();}, []);
  return <Modal title="重命名会话" onClose={onClose} busy={busy}>
    <form className="modal-form" onSubmit={event => {
      event.preventDefault();
      if (busy || !value.trim()) return;
      setBusy(true); setError("");
      void onSave(value.trim()).then(onClose).catch(cause => setError(String(cause))).finally(() => setBusy(false));
    }}>
      <label htmlFor="thread-rename-input">名称</label>
      <input id="thread-rename-input" ref={input} autoFocus maxLength={120} value={value} disabled={busy} onChange={event => setValue(event.target.value)} />
      {error ? <p className="error-banner" role="alert">{error}</p> : null}
      <footer className="modal-actions"><button type="button" disabled={busy} onClick={onClose}>取消</button><button className="primary-action" type="submit" disabled={busy || !value.trim()}>{busy ? "保存中…" : "保存"}</button></footer>
    </form>
  </Modal>;
}
