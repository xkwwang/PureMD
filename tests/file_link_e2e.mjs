// -*- mode: js -*-
// 回归：文档里的 file:/// 本地文件链接必须渲染成 <a>（markdown-it 默认拒绝 file: 协议，
// 会退化成 [文字](file:///...) 纯文本）。同时验证危险协议仍被拒绝。
import { spawn } from "child_process";
import { rmSync, mkdirSync, writeFileSync, cpSync } from "fs";
import os from "os";
import path from "path";
import { setTimeout as sleep } from "timers/promises";

const WS = globalThis.WebSocket;
const SRC = "D:\\00. APP\\PureMD\\md_preview_app\\PureMD";
const TMP = path.join(os.tmpdir(), "pm_filelink_e2e");
const EXE = path.join(TMP, "PureMD", "PureMD.exe");
const DOC = path.join(TMP, "fix", "doc.md");
const PORT = 9380;
const MD = "# 链接测试\n\n[数据库](file:///F:/00.%E6%96%87%E7%AB%A0/a.xlsx)\n\n[图件](file:///F:/00.%E6%96%87%E7%AB%A0/fig.png)\n\n[普通网](http://example.com)\n\n[危险](javascript:alert(1))\n\n| 图 | 文件 |\n|---|---|\n| 3.1 | [图谱](file:///F:/00.%E6%96%87%E7%AB%A0/fig3.png) |\n";
let pass = 0, fail = 0;
const ck = (c, m) => { if (c) { pass++; console.log("PASS", m); } else { fail++; console.log("FAIL", m); } };

rmSync(TMP, { recursive: true, force: true });
mkdirSync(path.join(TMP, "fix"), { recursive: true });
mkdirSync(path.join(TMP, "appdata"), { recursive: true });
cpSync(SRC, path.join(TMP, "PureMD"), { recursive: true });
for (const d of [".instances", ".sessions"]) {
  const p = path.join(TMP, "PureMD", "_internal", "mdpreview", d);
  rmSync(p, { recursive: true, force: true }); mkdirSync(p, { recursive: true });
}
writeFileSync(DOC, MD, "utf8");
async function fj(u) { for (let i = 0; i < 80; i++) { try { const r = await fetch(u); if (r.ok) return await r.json(); } catch (e) {} await sleep(250); } return null; }
let child = null;
async function main() {
  const env = Object.assign({}, process.env, {
    APPDATA: path.join(TMP, "appdata"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + PORT,
  });
  child = spawn(EXE, [DOC], { env, stdio: "ignore" });
  let page = null;
  for (let k = 0; k < 60; k++) {
    const l = await fj(`http://127.0.0.1:${PORT}/json/list`);
    if (l && l.length) { page = l.find(p => /PureMD/.test(p.title)) || l[0]; if (page?.webSocketDebuggerUrl) break; }
    await sleep(300);
  }
  if (!page) throw new Error("no CDP");
  const ws = new WS(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const pend = {};
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend[m.id]) { pend[m.id](m.result); delete pend[m.id]; } };
  const send = (method, params) => new Promise(r => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
  const J = async x => { const r = await send("Runtime.evaluate", { expression: x, returnByValue: true, awaitPromise: true }); return r.exceptionDetails ? { err: JSON.stringify(r.exceptionDetails).slice(0, 200) } : r.result.value; };

  for (let i = 0; i < 60; i++) {
    const ok = await J(`(function(){try{var f=document.querySelector('#views iframe');return !!(f&&f.contentDocument&&f.contentWindow.__pm&&f.contentDocument.querySelector('.markdown-body'));}catch(e){return false;}})()`);
    if (ok) break; await sleep(300);
  }
  const info = await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument;
    var links=[].slice.call(d.querySelectorAll('.markdown-body a')).map(function(a){return {t:a.textContent,h:a.getAttribute('href')||''};});
    var body=d.querySelector('.markdown-body').innerHTML;
    return {links:links,rawFileText:body.indexOf('[数据库](file:///')>=0};})()`);
  console.log("LINKS", JSON.stringify(info));
  ck(info.links.some(x => (x.h||"").indexOf("file:///") >= 0 && x.t === "数据库"), "正文里的 file:/// 链接渲染成 <a>");
  ck(info.links.some(x => (x.h||"").indexOf("file:///") >= 0 && x.t === "图件"), "第二个 file:/// 链接也正常");
  ck(info.links.some(x => (x.h||"").indexOf("file:///") >= 0 && x.t === "图谱"), "表格单元格里的 file:/// 链接正常");
  ck(!info.links.some(x => (x.h||"").indexOf("javascript:") >= 0), "javascript: 危险协议未被渲染成链接");
  ck(info.links.some(x => (x.h||"").indexOf("http://example.com") >= 0), "普通 http 链接不受影响");
  ck(info.rawFileText === false, "没有残留 [文字](file:///...) 纯文本");

  console.log(`\n== RESULT: ${pass} passed, ${fail} failed ==`);
  ws.close();
  if (child) { try { child.kill(); } catch (e) {} }
  await sleep(800);
  rmSync(TMP, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error("ERROR", e); if (child) try { child.kill(); } catch (x) {} process.exit(1); });
