// -*- mode: js -*-
// Mermaid 框图回归 e2e：技术路线 flowchart（subgraph / 多目标箭头 / <b><br/> / 中文）
// 用复制的临时 exe + 独立 APPDATA + 独立 CDP 端口，不触碰用户正在用的实例。
// 这里在 Node 侧复现 render_to_html() 的注入顺序（占位符 → CSS → Mermaid 引擎），
// 与 Python 产物等价；引擎加载、渲染、保存不写回 SVG 全部覆盖。
import { spawn, execFileSync } from "child_process";
import { rmSync, mkdirSync, readFileSync, writeFileSync, cpSync } from "fs";
import os from "os";
import path from "path";
import { setTimeout as sleep } from "timers/promises";

const WS = globalThis.WebSocket;
const ROOT = "D:\\00. APP\\PureMD";
const SRC = path.join(ROOT, "md_preview_app", "PureMD");
const TMP = path.join(os.tmpdir(), "pm_mermaid_e2e");
const EXE = path.join(TMP, "PureMD", "PureMD.exe");
const APPDATA = path.join(TMP, "appdata");
const FIX = path.join(TMP, "fix");
const PORT = 9360;
let pass = 0, fail = 0;
const check = (c, m) => { if (c) { pass++; console.log("PASS", m); } else { fail++; console.log("FAIL", m); } };

const tick = String.fromCharCode(96).repeat(3);
const MD = [
  "# 研究方法与整体技术路线", "",
  "整体技术路线框图如下：", "",
  tick + "mermaid",
  "flowchart TD",
  "    subgraph S1[\"第一阶段：野外受控采样与精细岩相学\"]",
  "        A1[\"<b>四矿床典型钻孔剖面编录</b><br/>• 庐枞盆地：罗河<br/>• 铜陵：大姚村\"]",
  "        A2[\"<b>高分辨显微织构表征</b><br/>• TIMA 自动矿物定量\"]",
  "        A1 --> A2",
  "    end",
  "    subgraph S2[\"第二阶段：多矿物原位微区分析\"]",
  "        B1[\"<b>磷酸盐</b><br/>• EPMA + LA-ICP-MS\"]",
  "        B2[\"<b>硅酸盐</b><br/>• 单斜辉石 REE\"]",
  "        A2 --> B1 & B2",
  "    end",
  "    B1 --> C1", "    B2 --> C1",
  "    C1[\"<b>第三阶段：统一理论模型与深部勘查指标体系</b>\"]",
  tick, "",
  "---", "", "## 六、实物工作量", "", "后续正文段落，用于验证图后面内容仍正常。", ""
].join("\n");

rmSync(TMP, { recursive: true, force: true });
mkdirSync(APPDATA, { recursive: true });
mkdirSync(FIX, { recursive: true });
cpSync(SRC, path.join(TMP, "PureMD"), { recursive: true });
for (const d of [".instances", ".sessions"]) {
  const p = path.join(TMP, "PureMD", "_internal", "mdpreview", d);
  rmSync(p, { recursive: true, force: true });
  mkdirSync(p, { recursive: true });
}
const DOC = path.join(FIX, "route.md");
const SIMPLE = path.join(FIX, "simple.md");
writeFileSync(DOC, MD, "utf8");
writeFileSync(SIMPLE, "# 启动页\n\n普通文档\n", "utf8");

// 复现 render_to_html()：占位符 → overrides CSS → Mermaid 引擎（顺序不能乱）
let html = readFileSync(path.join(ROOT, "mdpreview", "template.html"), "utf8");
const b64 = Buffer.from(JSON.stringify({ name: "route.md", text: MD }), "utf8").toString("base64");
html = html.replace("/*__EMBED_JSON_B64__*/", () => b64);
const ov = readFileSync(path.join(ROOT, "mdpreview", "wb_overrides.css"), "utf8");
html = html.replace("</head>", () => "<style>" + ov + "</style></head>");
const lib = readFileSync(path.join(ROOT, "mdpreview", "mermaid.min.js"), "utf8").replace(/<\/script/g, "<\\/script");
html = html.replace("</head>", () => '<script id="pm-mermaid-lib">' + lib + "</script></head>");

async function fetchJSON(url) {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(url); if (r.ok) return await r.json(); } catch (e) {}
    await sleep(250);
  }
  return null;
}
let child = null;
async function main() {
  const env = Object.assign({}, process.env, {
    APPDATA, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + PORT,
  });
  child = spawn(EXE, [SIMPLE], { env, stdio: "ignore" });
  const list = await fetchJSON(`http://127.0.0.1:${PORT}/json/list`);
  if (!list) throw new Error("no CDP");
  const page = list.find((p) => /PureMD/.test(p.title)) || list[0];
  const ws = new WS(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = {}; const errors = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.method === "Runtime.exceptionThrown") {
      const d = m.params && m.params.exceptionDetails;
      errors.push(String(d && (d.text || (d.exception && d.exception.description)) || "").slice(0, 200));
    }
    if (m.id && pending[m.id]) { pending[m.id](m.result); delete pending[m.id]; }
  };
  const send = (method, params) => new Promise((res) => { const i = ++id; pending[i] = res; ws.send(JSON.stringify({ id: i, method, params })); });
  const J = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300));
    return r.result.value;
  };

  for (let i = 0; i < 60; i++) {
    const ok = await J(`(function(){try{var f=document.querySelector('#views iframe');return !!(f&&f.contentDocument&&f.contentWindow.__pm);}catch(e){return false;}})()`);
    if (ok) break;
    await sleep(300);
  }
  // 用真实 srcdoc 替换首屏（等价于新 exe 双击该文档）
  await J(`window.__addTab({name:"route.md",path:${JSON.stringify(DOC)},html:${JSON.stringify(html)}}); true`);
  await J(`window.__findDia=function(){var fs=document.querySelectorAll('#views iframe');for(var i=0;i<fs.length;i++){try{var d=fs[i].contentDocument;if(d&&d.querySelector('.pm-mermaid'))return fs[i];}catch(e){}}return null;}; true`);

  let s = null;
  for (let i = 0; i < 60; i++) {
    s = await J(`(function(){try{
      var f=window.__findDia(); if(!f) return null;
      var d=f.contentDocument, pm=f.contentWindow.__pm;
      var bt=pm?pm.buildText():'';
      var NL=String.fromCharCode(10),CR=String.fromCharCode(13);
      var norm=pm?pm.baseText().split(CR+NL).join(NL):'';
      var tk=String.fromCharCode(96).repeat(3);
      return {lib:!!d.getElementById('pm-mermaid-lib'),mtype:typeof f.contentWindow.mermaid,
        n:d.querySelectorAll('.pm-mermaid').length,
        svg:d.querySelectorAll('.pm-mermaid-view svg').length,
        err:d.querySelectorAll('.pm-mermaid-error,.pm-mermaid-missing').length,
        codeblock:d.querySelectorAll('pre > code.language-mermaid').length,
        txt:(d.querySelector('.pm-mermaid-view')||{}).textContent||'',
        hasPm:!!pm,dirty:pm?pm.dirtyCount():-1,
        roundtrip:pm?(bt===norm):false,
        keepsMermaid:bt.indexOf(tk+'mermaid')>=0&&bt.indexOf('flowchart TD')>=0,
        noSvgInText:bt.indexOf('<svg')<0&&bt.indexOf('pm-mermaid')<0};
    }catch(e){return {ex:String(e)};}})()`);
    if (s && (s.svg > 0 || s.err > 0)) break;
    await sleep(300);
  }
  console.log("STATE", JSON.stringify({ ...s, txt: (s.txt || "").slice(0, 80) }));
  console.log("CDP_ERRORS", JSON.stringify(errors.slice(0, 4)));
  check(!!s && s.lib, "srcdoc 内含本地 Mermaid 引擎");
  check(!!s && s.mtype === "object", "Mermaid 引擎成功挂载（离线、无 CDN）");
  check(!!s && s.n === 1, "```mermaid 块被识别为图容器");
  check(!!s && s.codeblock === 0, "不再把框图显示成一屏代码");
  check(!!s && s.svg >= 1, "成功渲染 SVG 技术路线框图");
  check(!!s && s.err === 0, "无渲染错误 / 无引擎缺失提示");
  check(!!s && /第一阶段/.test(s.txt || ""), "SVG 含中文阶段标题");
  check(!!s && s.dirty === 0, "渲染图不算文档改动（dirtyCount=0）");
  check(!!s && s.roundtrip, "buildText() 与规范化源文本逐字节一致");
  check(!!s && s.keepsMermaid, "buildText() 仍保留原始 ```mermaid 代码块");
  check(!!s && s.noSvgInText, "buildText() 不含任何 SVG / 图容器 HTML");

  // 点击放大灯箱
  await J(`(function(){window.__findDia().contentDocument.querySelector('.pm-mermaid').click();return true;})()`);
  await sleep(300);
  const light = await J(`(function(){var f=window.__findDia(),d=f.contentDocument;var b=d.getElementById('pmLight');return {on:b.classList.contains('on'),svg:b.querySelectorAll('svg').length};})()`);
  console.log("LIGHTBOX", JSON.stringify(light));
  check(light.on === true && light.svg === 1, "点击图可打开原尺寸放大灯箱");
  await J(`(function(){window.__findDia().contentDocument.getElementById('pmLightClose').click();return true;})()`);
  await sleep(200);
  check(await J(`(function(){return !window.__findDia().contentDocument.getElementById('pmLight').classList.contains('on');})()`), "灯箱可关闭");

  // 编辑模式下仍不写回 SVG
  await J(`document.getElementById('editBtn').click()`);
  await sleep(700);
  const ed = await J(`(function(){var f=window.__findDia(),pm=f.contentWindow.__pm,bt=pm.buildText();var NL=String.fromCharCode(10),CR=String.fromCharCode(13);return {dirty:pm.dirtyCount(),rt:bt===pm.baseText().split(CR+NL).join(NL),noSvg:bt.indexOf('<svg')<0,ce:f.contentDocument.querySelector('.pm-mermaid').getAttribute('contenteditable')};})()`);
  console.log("EDIT_STATE", JSON.stringify(ed));
  check(ed.dirty === 0, "编辑模式下不误报改动");
  check(ed.rt === true, "编辑模式下 buildText 仍逐字节一致");
  check(ed.ce === "false", "图容器 contenteditable=false");

  console.log(`\n== RESULT: ${pass} passed, ${fail} failed ==`);
  ws.close();
  if (child) { try { child.kill(); } catch (e) {} }
  await sleep(800);
  rmSync(TMP, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error("ERROR", e); if (child) try { child.kill(); } catch (x) {} process.exit(1); });
