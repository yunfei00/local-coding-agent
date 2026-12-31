import {ProjectFileLink} from "./ProjectFileLink";
const labels = {added: "新增", modified: "修改", deleted: "删除"} as const;
type FileChange = {path: string; kind: keyof typeof labels};
export type TurnFileChanges = {files: FileChange[]; total: number; limited: boolean};

export function readTurnFileChanges(value: unknown): TurnFileChanges | undefined {
  if (typeof value !== "object" || value === null) return;
  const {files, total, limited} = value as Partial<TurnFileChanges>;
  if (!Array.isArray(files)) return;
  const entries = files.filter(file => file && typeof file.path === "string" && Object.hasOwn(labels, file.kind));
  if (!entries.length && !limited) return;
  return {files: entries, total: typeof total === "number" ? total : entries.length, limited: limited === true};
}

export function TurnFileList({changes}: {changes: TurnFileChanges}) {
  return <section className="turn-file-list" aria-label="本轮工作区变更">
    <header><strong>本轮工作区变更</strong><span>{changes.total} 个文件</span></header>
    {changes.files.length > 0 && <ul>
      {changes.files.map(file => <li key={file.path}>
        <span className="turn-file-kind" data-kind={file.kind}>{labels[file.kind]}</span>
        {file.kind==="deleted"?<span>{file.path}</span>:<ProjectFileLink path={file.path}>{file.path}</ProjectFileLink>}
      </li>)}
    </ul>}
    {changes.limited && <p>清单仅显示已核对的文件。</p>}
  </section>;
}
