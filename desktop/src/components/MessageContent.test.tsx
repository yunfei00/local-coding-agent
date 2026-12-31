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
  it("keeps loose lists, quoted labels and compact Chinese bold punctuation together",()=>{
    const html=project('具体策略\n\n- **第一步：**保存**设置**\n\n\n- **"第二步"**验证\n\n- ** 第三步： **检查');
    expect(html.match(/<li>/g)).toHaveLength(3);
    expect(html).toContain("<strong>第一步：</strong> 保存<strong>设置</strong>");
    expect(html).toContain("<strong>&quot;第二步&quot;</strong> 验证");
    expect(html).toContain("<strong>第三步：</strong> 检查");
    expect(html).not.toContain("**");
    for(const list of ["•\n第一步\n•\n第二步","-\n第一步\n\n-\n第二步","1.\r\n第一步\r\n2.\r\n第二步"]){
      const rendered=project(list);
      expect(rendered.match(/<li>/g)).toHaveLength(2);
      expect(rendered).not.toContain("<li></li>");
    }
  });

  it("repairs overescaped arrow notation in answers without rewriting code, math or literal escapes",()=>{
    const html=project("开始 $\\\\rightarrow$ 中间 \\$\\rightarrow\\$ 结束 \\(\\rightarrow\\) 完成 `$\\rightarrow$` 输出");
    expect(html).toContain("<mo>→</mo>");
    expect(html).toContain("中间 → 结束 → 完成 → 输出");
    const literal="**测试：**示例 $\\rightarrow$";
    const code=project("`"+literal+"`\n\n```text\n"+literal+"\n•\n文字\n```\n\n\\*\\*强调：\\*\\*保留");
    expect(code).toContain("<code>"+literal+"</code>");
    expect(code).toContain(literal+"\n•\n文字");
    expect(code).toContain("**强调：**保留");
  });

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
