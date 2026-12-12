// -*- mode: js -*-
// 回归：编辑含中文路径的链接/图片所在段落后保存，路径不得变成 %E6%95%B0 一长串转义符。
// 根因：markdown-it 对 href/src 做 URL 编码；inlineMD 保存时未还原（图片有 data-pm-src，
// 链接没有）。修复：inlineMD 的 a/img 分支用 decodeURI 还原编码的中文路径。
import { spawn } from "child_process";
import { rmSync, mkdirSync, writeFileSync, cpSync, readFileSync } from "fs";
import os from "os";
import path from "path";
import { setTimeout as sleep } from "timers/promises";

const WS = globalThis.WebSocket;
const SRC = "D:\\00. APP\\PureMD\\md_preview_app\\PureMD";
const TMP = path.join(os.tmpdir(), "pm_zhpath_e2e");
const EXE = path.join(TMP, "PureMD", "PureMD.exe");
const DOC = path.join(TMP, "fix", "doc.md");
const PORT = 9378;
const MD = "# 标题\n\n[中文目录链接](D:/数据/矽卡岩/图件.png)\n\n![中文图片](D:/数据/矽卡岩/照片.png)\n\n[带空格的链接](D:/my%20docs/report.pdf)\n\n结尾段落。\n";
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
    const ok = await J(`(function(){try{var f=document.querySelector('#views iframe');return !!(f&&f.contentDocument&&f.contentWindow.__pm);}catch(e){return false;}})()`);
    if (ok) break; await sleep(300);
  }
  // 未编辑时 buildText 本就逐字节沿用原文
  const b0 = await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');return f.contentWindow.__pm.buildText();})()`);
  ck(b0.indexOf("D:/数据/矽卡岩/图件.png") >= 0, "未编辑时 buildText 保留原始中文路径");

  await J(`document.getElementById('editBtn').click()`); await sleep(400);
  // 编辑链接所在段落、图片所在段落、以及带 %20 的链接段落
  await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument;
    var as=d.querySelectorAll('a');
    [].forEach.call(as,function(a,i){var r=d.createRange();r.setStart(a,0);r.setEnd(a,0);var s=d.getSelection();s.removeAllRanges();s.addRange(r);d.execCommand('insertText',false,'X'+i);});
    var im=d.querySelector('img');if(im){var r2=d.createRange();r2.setStart(im.parentNode,0);r2.setEnd(im.parentNode,0);var s2=d.getSelection();s2.removeAllRanges();s2.addRange(r2);d.execCommand('insertText',false,'P');}
    return true;})()`);
  await sleep(600);

  const b1 = await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');return f.contentWindow.__pm.buildText();})()`);
  console.log("BUILD", JSON.stringify(b1.slice(0, 220)));
  ck(b1.indexOf("D:/数据/矽卡岩/图件.png") >= 0, "编辑后 buildText：链接中文路径未被编码");
  ck(b1.indexOf("D:/数据/矽卡岩/照片.png") >= 0, "编辑后 buildText：图片中文路径未被编码");
  ck(b1.indexOf("%E6%95%B0") < 0, "编辑后 buildText 不含 %E6%95%B0 转义符");

  await J(`document.getElementById('saveBtn').click()`);
  await sleep(1400);
  const saved = readFileSync(DOC, "utf8");
  console.log("SAVED", JSON.stringify(saved.slice(0, 220)));
  ck(saved.indexOf("D:/数据/矽卡岩/图件.png") >= 0, "保存后源文件：链接中文路径完整");
  ck(saved.indexOf("D:/数据/矽卡岩/照片.png") >= 0, "保存后源文件：图片中文路径完整");
  ck(saved.indexOf("%E6%95%B0") < 0, "保存后源文件不含 %E6%95%B0 转义符");
  ck(saved.indexOf("D:/my%20docs/report.pdf") >= 0, "合法空格编码 %20 未被误解码");

  console.log(`\n== RESULT: ${pass} passed, ${fail} failed ==`);
  ws.close();
  if (child) { try { child.kill(); } catch (e) {} }
  await sleep(800);
  rmSync(TMP, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error("ERROR", e); if (child) try { child.kill(); } catch (x) {} process.exit(1); });
