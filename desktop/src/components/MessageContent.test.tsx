import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MessageContent } from "./MessageContent";
import { FileScopeContext } from "./ProjectFileLink";
import { TurnFileList } from "./TurnFileList";

function project(text:string) {
  return renderToStaticMarkup(<FileScopeContext.Provider value={{projectId:"p",threadId:"t"}}>
    <MessageContent markdown text={text} />
  </FileScopeContext.Provider>);
}

it("links Windows output paths, relative paths and encoded local Markdown links",()=>{
  const html=project("输出：D:\\测试 项目\\dist\\Setup 2.6.0.exe，另有 `dist/报告 01.pptx` 和 [压缩包](dist/Demo%20x64.zip)。\n\nfile.txt");
  expect(html.match(/class="project-file-link"/g)).toHaveLength(4);
  expect(html).toContain("Setup 2.6.0.exe");
  expect(html).toContain("dist/报告 01.pptx");
  expect(html).toContain("dist/Demo x64.zip");
  expect(project("[下载](file:///C:/build/Report.pdf)")).toContain("C:/build/Report.pdf");
});

it("preserves external links, commands, math, fences, user inputs and private chat",()=>{
  const text="https://example.com/data.zip [文档](https://example.com/file.pdf) `npm run build`\n\n```js\nconst x='dist/Setup.exe'\n```\n\n$\\rightarrow$";
  const html=project(text);
  expect(html).not.toContain("project-file-link");
  expect(project("`node dist/app.js` 和 `../secret.txt`")).not.toContain("project-file-link");
  expect(project("路径：dist/安装包 (x64).exe")).toContain("安装包 (x64).exe</button>");
  expect(html).toContain("https://example.com/file.pdf");
  expect(html).toContain("<mo>→</mo>");
  expect(renderToStaticMarkup(<MessageContent markdown privateChat text="dist/X.exe"/>)).not.toContain("project-file-link");
  expect(renderToStaticMarkup(<MessageContent markdown={false} text="dist/X.exe"/>)).not.toContain("project-file-link");
});

it("leaves deleted files in the turn receipt as plain text",()=>{
  const html=renderToStaticMarkup(<FileScopeContext.Provider value={{projectId:"p",threadId:"t"}}>
    <TurnFileList changes={{files:[{kind:"modified",path:"src/app.ts"},{kind:"deleted",path:"old.ts"}],total:2,limited:false}}/>
  </FileScopeContext.Provider>);
  expect(html.match(/class="project-file-link"/g)).toHaveLength(1);
  expect(html).toContain("src/app.ts");
  expect(html).toContain("old.ts");
});

it("renders inline and display math while keeping fenced LaTeX literal", () => {
  const text = "下一步 $\\rightarrow$ 结果\n\n$$\n\\frac{1}{2}\n$$\n\n```text\n$\\rightarrow$\n```";
  const html = renderToStaticMarkup(<MessageContent markdown text={text} />);
  expect(html).toContain("<mo>→</mo>");
  expect(html).toContain('class="katex-display"');
  expect(html).toContain('<code class="language-text">$\\rightarrow$');
});

describe("message rendering", () => {
  it("renders Markdown code and tables without executing HTML or dangerous links", () => {
    const html = renderToStaticMarkup(<MessageContent markdown text={"### Result\n\n```python\nprint(1)\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n<script>alert(1)</script>\n\n[unsafe](javascript:alert(1))"} />);
    expect(html).toContain("<h3>Result</h3>");
    expect(html).toContain("<table>");
    expect(html).toContain("language-python");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain('href="javascript:');
  });

  it("preserves user input as plain text", () => {
    const html = renderToStaticMarkup(<MessageContent markdown={false} text={"<img src=x onerror=alert(1)>\n**literal**"} />);
    expect(html).not.toContain("<img");
    expect(html).toContain("**literal**");
    expect(html).toContain("&lt;img");
  });
});
