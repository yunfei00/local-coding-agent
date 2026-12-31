import { useContext, useRef, useState } from "react";
import {FileScopeContext,linkProjectFiles,ProjectFileLink} from "./ProjectFileLink";
import Markdown, { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import {remarkChatMarkdown} from "../lib/chatMarkdown";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";

function CopyButton({ text, label = "复制" }: { text: string | (() => string); label?: string }) {
  const [status, setStatus] = useState(label);
  return <button type="button" className="copy-button" onClick={() => {
    void window.localAgent.copyText(typeof text === "function" ? text() : text).then(() => setStatus("已复制")).catch(() => setStatus("复制失败"));
  }}>{status}</button>;
}

function CodeBlock({children}: {children?: React.ReactNode}) {
  const pre = useRef<HTMLPreElement>(null);
  return <div className="code-block"><CopyButton text={() => pre.current?.textContent ?? extractText(children)} label="复制代码" /><pre ref={pre}>{children}</pre></div>;
}

const markdownComponents: Components = {
      // Raw HTML is disabled by react-markdown; javascript: URLs are filtered.
      a: ({ children, href, node }) => typeof node?.properties.dataProjectFile==="string"
        ? <ProjectFileLink path={node.properties.dataProjectFile}>{children}</ProjectFileLink>
        : <a href={href} target="_blank" rel="noreferrer">{children}</a>,
      pre: CodeBlock,
};

const privateComponents: Components = {...markdownComponents, img: ({alt}) => <span>{alt || "已阻止加载外部图片"}</span>};
export function MessageContent({ text, markdown, privateChat, actions }: {
  text: string; markdown: boolean; privateChat?: boolean; actions?:React.ReactNode;
}) {
  const files=useContext(FileScopeContext);
  return <div className="message-content">
    {markdown ? <div className="chat-markdown"><Markdown remarkPlugins={[remarkGfm,remarkMath,remarkChatMarkdown]}
      rehypePlugins={files&&!privateChat?[linkProjectFiles,rehypeKatex]:[rehypeKatex]}
      components={privateChat?privateComponents:markdownComponents}>{text}</Markdown></div> : <div className="plain-message">{text}</div>}
    {text && <CopyButton text={text} label="复制消息" />}
    {actions}
  </div>;
}

function extractText(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (node && typeof node === "object" && "props" in node) {
    return extractText((node as { props: { children?: unknown } }).props.children);
  }
  return "";
}
