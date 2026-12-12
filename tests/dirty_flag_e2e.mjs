// 回归：中文输入/CRLF 文档下，打字后「保存」按钮不得误变「已保存」，源文件不得被自动写回。
import { spawn } from "child_process";
import { rmSync, mkdirSync, copyFileSync, cpSync, readFileSync, statSync } from "fs";
import os from "os";
import path from "path";
import { setTimeout as sleep } from "timers/promises";

const WS = globalThis.WebSocket;
const SRC = "D:\\00. APP\\PureMD\\md_preview_app\\PureMD";
const REAL = "C:\\codex项目文件\\1.文献总结\\单篇文献总结\\精读\\矽卡岩铁矿\\2019-Chang-SEG-SP-中国矽卡岩矿床时空分布构造背景与成矿规律\\2019-Chang-SEG-SP-中国矽卡岩矿床时空分布构造背景与成矿规律.md";
const TMP = path.join(os.tmpdir(), "pm_dirty_fix_e2e");
const EXE = path.join(TMP, "PureMD", "PureMD.exe");
const APPDATA = path.join(TMP, "appdata");
const FIX = path.join(TMP, "fix");
const DOC = path.join(FIX, "doc.md");
const PORT = 9368;
let pass = 0, fail = 0;
const ck = (c, m) => { if (c) { pass++; console.log("PASS", m); } else { fail++; console.log("FAIL", m); } };

rmSync(TMP, { recursive: true, force: true });
mkdirSync(APPDATA, { recursive: true }); mkdirSync(FIX, { recursive: true });
cpSync(SRC, path.join(TMP, "PureMD"), { recursive: true });
copyFileSync(REAL, DOC);
for (const d of [".instances", ".sessions"]) {
  const p = path.join(TMP, "PureMD", "_internal", "mdpreview", d);
  rmSync(p, { recursive: true, force: true }); mkdirSync(p, { recursive: true });
}
const snap = () => ({ text: readFileSync(DOC, "utf8"), mtime: statSync(DOC).mtimeMs });
async function fetchJSON(url) {
  for (let i = 0; i < 80; i++) { try { const r = await fetch(url); if (r.ok) return await r.json(); } catch (e) {} await sleep(250); } return null;
}
let child = null;
async function main() {
  const env = Object.assign({}, process.env, { APPDATA, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + PORT });
  child = spawn(EXE, [DOC], { env, stdio: "ignore" });
  let page = null;
  for (let k = 0; k < 60; k++) {
    const list = await fetchJSON(`http://127.0.0.1:${PORT}/json/list`);
    if (list && list.length) { page = list.find(p => /PureMD/.test(p.title)) || list[0]; if (page?.webSocketDebuggerUrl) break; }
    await sleep(300);
  }
  if (!page) throw new Error("no CDP");
  const ws = new WS(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = {};
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending[m.id]) { pending[m.id](m.result); delete pending[m.id]; } };
  const send = (method, params) => new Promise(res => { const i = ++id; pending[i] = res; ws.send(JSON.stringify({ id: i, method, params })); });
  const J = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) return { evalError: JSON.stringify(r.exceptionDetails).slice(0, 200) };
    return r.result.value;
  };
  for (let i = 0; i < 80; i++) {
    const ok = await J(`(function(){try{var f=document.querySelector('#views iframe');return !!(f&&f.contentDocument&&f.contentWindow.__pm&&f.contentDocument.querySelector('.markdown-body'));}catch(e){return false;}})()`);
    if (ok) break; await sleep(300);
  }
  const btn = () => J(`document.getElementById('saveBtn').textContent`);
  const base = snap();

  await J(`document.getElementById('editBtn').click()`);
  await sleep(500);
  ck(await btn() === "已保存", "刚进入编辑：按钮为「已保存」");

  // 在普通段落插入一个字 → 按钮应变「保存」
  await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument;
    var ps=d.querySelectorAll('.markdown-body p');
    for(var i=0;i<ps.length;i++){var n=ps[i].firstChild;if(n&&n.nodeType===3&&n.nodeValue.length>10){
      var s=d.getSelection(),r=d.createRange();r.setStart(n,1);r.setEnd(n,1);s.removeAllRanges();s.addRange(r);
      d.execCommand('insertText',false,'测');return true;}}return false;})()`);
  await sleep(150);
  ck(await btn() === "保存", "打字后立即：按钮为「保存」");
  await sleep(900);   // 等 350ms 防抖 reconcile 执行
  ck(await btn() === "保存", "350ms 防抖比对后：按钮仍为「保存」（未被误清）");
  await sleep(1500);
  ck(await btn() === "保存", "持续 2.5 秒后：按钮仍为「保存」");

  // 中文输入法组字 → 上屏
  await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument;
    var p=d.querySelectorAll('.markdown-body p')[1],n=p.firstChild,s=d.getSelection(),r=d.createRange();
    r.setStart(n,2);r.setEnd(n,2);s.removeAllRanges();s.addRange(r);
    var c=d.getElementById('content');
    c.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    d.execCommand('insertText',false,'碳');
    c.dispatchEvent(new InputEvent('input',{bubbles:true,data:'碳',isComposing:true}));
    return true;})()`);
  await sleep(600);
  ck(await btn() === "保存", "中文组字期间：按钮仍为「保存」");
  await J(`(function(){var d=document.querySelector('#views iframe:not([style*="display: none"])').contentDocument;
    var c=d.getElementById('content');
    c.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'碳'}));
    c.dispatchEvent(new InputEvent('input',{bubbles:true,data:'碳',isComposing:false}));return true;})()`);
  await sleep(900);
  ck(await btn() === "保存", "中文上屏后：按钮仍为「保存」");

  const after = snap();
  ck(after.text === base.text && after.mtime === base.mtime, "全程未点保存：源文件未被写回（内容与 mtime 均不变）");

  console.log(`\n== RESULT: ${pass} passed, ${fail} failed ==`);
  ws.close();
  if (child) { try { child.kill(); } catch (e) {} }
  await sleep(800);
  rmSync(TMP, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error("ERROR", e); if (child) try { child.kill(); } catch (x) {} process.exit(1); });
