// -*- mode: js -*-
// 回归：在【真实 CRLF + 复杂块】文档里粘贴内容后保存，内容必须仍在源文件与重渲染后的 DOM 里。
// 背景：曾收到「复制粘贴后保存就没了」的反馈；排查确认内容实际写入正常，
// 此测试锁定该行为，防止后续粘贴/保存链路回归。
import { spawn } from "child_process";
import { rmSync, mkdirSync, copyFileSync, cpSync, readFileSync } from "fs";
import os from "os";
import path from "path";
import { setTimeout as sleep } from "timers/promises";

const WS = globalThis.WebSocket;
const SRC = "D:\\00. APP\\PureMD\\md_preview_app\\PureMD";
const REAL = "C:\\Antigravity\\文献总结-antigravity\\博士论文前言-矽卡岩型铁矿与IOA型铁矿综合对比国内外研究现状（罗河vs龙桥）.md";
const TMP = path.join(os.tmpdir(), "pm_paste_survives");
const EXE = path.join(TMP, "PureMD", "PureMD.exe");
const DOC = path.join(TMP, "fix", "doc.md");
const PORT = 9376;
const TAG = "PASTETOKEN42";
let pass = 0, fail = 0;
const ck = (c, m) => { if (c) { pass++; console.log("PASS", m); } else { fail++; console.log("FAIL", m); } };

rmSync(TMP, { recursive: true, force: true });
mkdirSync(path.join(TMP, "fix"), { recursive: true });
mkdirSync(path.join(TMP, "appdata"), { recursive: true });
cpSync(SRC, path.join(TMP, "PureMD"), { recursive: true });
copyFileSync(REAL, DOC);
for (const d of [".instances", ".sessions"]) {
  const p = path.join(TMP, "PureMD", "_internal", "mdpreview", d);
  rmSync(p, { recursive: true, force: true }); mkdirSync(p, { recursive: true });
}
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

  for (let i = 0; i < 80; i++) {
    const ok = await J(`(function(){try{var f=document.querySelector('#views iframe');return !!(f&&f.contentDocument&&f.contentWindow.__pm&&f.contentDocument.querySelector('.markdown-body'));}catch(e){return false;}})()`);
    if (ok) break; await sleep(300);
  }
  await J(`document.getElementById('editBtn').click()`); await sleep(500);

  // 在真实文档第一个段落末尾粘贴富文本标记
  await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument;
    var p=d.querySelector('.markdown-body > p[data-l]'),n=p.lastChild;var s=d.getSelection(),r=d.createRange();
    r.setStart(n,n.nodeValue.length);r.setEnd(n,n.nodeValue.length);s.removeAllRanges();s.addRange(r);
    var dt=new DataTransfer();dt.setData('text/html','<b>${TAG}</b>');dt.setData('text/plain','${TAG}');
    d.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt}));return true;})()`);
  await sleep(1200);

  const before = await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');var pm=f.contentWindow.__pm;
    return {buildHas:pm.buildText().indexOf('${TAG}')>=0,domHas:f.contentDocument.body.textContent.indexOf('${TAG}')>=0};})()`);
  ck(before.buildHas === true, "粘贴后：buildText 含粘贴内容");
  ck(before.domHas === true, "粘贴后：DOM 可见粘贴内容");

  await J(`document.getElementById('saveBtn').click()`);
  await sleep(1800);
  const saved = readFileSync(DOC, "utf8");
  ck(saved.indexOf("**" + TAG + "**") >= 0 || saved.indexOf(TAG) >= 0, "保存后：源文件含粘贴内容");

  const after = await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument;
    return {domHas:d.body.textContent.indexOf('${TAG}')>=0,
      el:[].slice.call(d.querySelectorAll('b,strong')).filter(function(x){return x.textContent==='${TAG}';}).length};})()`);
  ck(after.domHas === true, "保存并重渲染后：DOM 仍可见粘贴内容");
  ck(after.el >= 1, "保存并重渲染后：粗体标记形态正确");

  console.log(`\n== RESULT: ${pass} passed, ${fail} failed ==`);
  ws.close();
  if (child) { try { child.kill(); } catch (e) {} }
  await sleep(800);
  rmSync(TMP, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error("ERROR", e); if (child) try { child.kill(); } catch (x) {} process.exit(1); });
