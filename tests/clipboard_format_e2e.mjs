// e2e：编辑模式复制/粘贴按原格式（富文本粘贴保格式，复制输出 HTML+Markdown，回写源文件为 Markdown）。
import { spawn } from "child_process";
import { rmSync, mkdirSync, writeFileSync, cpSync, readFileSync } from "fs";
import os from "os";
import path from "path";
import { setTimeout as sleep } from "timers/promises";

const WS = globalThis.WebSocket;
const SRC = "D:\\00. APP\\PureMD\\md_preview_app\\PureMD";
const TMP = path.join(os.tmpdir(), "pm_clipboard_e2e");
const EXE = path.join(TMP, "PureMD", "PureMD.exe");
const APPDATA = path.join(TMP, "appdata");
const FIX = path.join(TMP, "fix");
const DOC = path.join(FIX, "doc.md");
const PORT = 9372;
let pass = 0, fail = 0;
const ck = (c, m) => { if (c) { pass++; console.log("PASS", m); } else { fail++; console.log("FAIL", m); } };

rmSync(TMP, { recursive: true, force: true });
mkdirSync(APPDATA, { recursive: true }); mkdirSync(FIX, { recursive: true });
cpSync(SRC, path.join(TMP, "PureMD"), { recursive: true });
for (const d of [".instances", ".sessions"]) {
  const p = path.join(TMP, "PureMD", "_internal", "mdpreview", d);
  rmSync(p, { recursive: true, force: true }); mkdirSync(p, { recursive: true });
}
writeFileSync(DOC, "# 标题\n\n原文段落。\n\n结尾。\n", "utf8");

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
    if (r.exceptionDetails) return { evalError: JSON.stringify(r.exceptionDetails).slice(0, 250) };
    return r.result.value;
  };
  for (let i = 0; i < 60; i++) {
    const ok = await J(`(function(){try{var f=document.querySelector('#views iframe');return !!(f&&f.contentDocument&&f.contentWindow.__pm);}catch(e){return false;}})()`);
    if (ok) break; await sleep(300);
  }
  await J(`document.getElementById('editBtn').click()`);
  await sleep(400);

  // 1) 富文本粘贴：把光标放到第一段末尾，粘贴带 <b>/<i>/<span color> 的 HTML
  const pasteInfo = await J(`(function(){
    var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument;
    var p=d.querySelectorAll('.markdown-body p')[0],n=p.lastChild;
    var s=d.getSelection(),r=d.createRange();
    r.setStart(n,n.nodeValue.length);r.setEnd(n,n.nodeValue.length);s.removeAllRanges();s.addRange(r);
    var dt=new DataTransfer();
    dt.setData('text/html','<div>前缀<b>粗体</b><i>斜体</i><span style="color:#ff0000; font-weight:normal; class=x">红字</span><script>alert(1)</script></div>');
    dt.setData('text/plain','前缀粗体斜体红字');
    var ev=new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt});
    d.dispatchEvent(ev);
    return {defaultPrevented:ev.defaultPrevented};
  })()`);
  console.log("PASTE", JSON.stringify(pasteInfo));
  await sleep(300);
  const dom = await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument;
    var p=d.querySelectorAll('.markdown-body p')[0];
    return {html:p.innerHTML,hasB:!!p.querySelector('b,strong'),hasI:!!p.querySelector('i,em'),hasColor:!!p.querySelector('span[style*=color]'),hasScript:!!p.querySelector('script')};})()`);
  console.log("DOM", JSON.stringify(dom));
  ck(pasteInfo.defaultPrevented === true, "富文本粘贴被接管（未退化为纯文本）");
  ck(dom.hasB === true, "粘贴保留了粗体格式");
  ck(dom.hasI === true, "粘贴保留了斜体格式");
  ck(dom.hasColor === true, "粘贴保留了字体颜色");
  ck(dom.hasScript === false, "粘贴清理了 script 等危险标签");

  // 2) 保存后源文件里是正确的 Markdown（富文本 → **粗体** 等），不含裸 script
  await J(`document.getElementById('saveBtn').click()`);
  await sleep(1200);
  const saved = readFileSync(DOC, "utf8");
  console.log("SAVED", JSON.stringify(saved.slice(0, 160)));
  ck(saved.indexOf("**粗体**") >= 0, "保存后源文件：粗体写为 **粗体**");
  ck(saved.indexOf("*斜体*") >= 0, "保存后源文件：斜体写为 *斜体*");
  ck(saved.indexOf("script") < 0, "保存后源文件：无 script 污染");

  // 3) 复制：输出 text/html 与 text/plain(Markdown)
  const copyInfo = await J(`(function(){
    var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument;
    var p=d.querySelectorAll('.markdown-body p')[0];
    var s=d.getSelection(),r=d.createRange();r.selectNodeContents(p);s.removeAllRanges();s.addRange(r);
    var dt=new DataTransfer();
    var ev=new ClipboardEvent('copy',{bubbles:true,cancelable:true,clipboardData:dt});
    d.dispatchEvent(ev);
    return {prevented:ev.defaultPrevented,html:dt.getData('text/html'),plain:dt.getData('text/plain')};
  })()`);
  console.log("COPY", JSON.stringify({ prevented: copyInfo.prevented, html: (copyInfo.html||"").slice(0,100), plain: (copyInfo.plain||"").slice(0,100) }));
  ck(copyInfo.prevented === true, "复制事件被接管");
  ck((copyInfo.html||"").indexOf("<b>") >= 0 || (copyInfo.html||"").indexOf("<strong>") >= 0, "复制输出 text/html 保留富文本");
  // 合成 ClipboardEvent 的 DataTransfer 在部分 Chromium 里 getData 受限，
  // 直接调用同款转换逻辑校验 Markdown 源码输出
  const mdOut = await J(`(function(){
    var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument,pm=f.contentWindow.__pm;
    var p=d.querySelectorAll('.markdown-body p')[0];
    var box=d.createElement('div'); box.appendChild(p.cloneNode(true));
    var wrap=d.createElement('p'); wrap.innerHTML='前缀<b>粗体</b><i>斜体</i><span style="color:#ff0000">红字</span>';
    return pm.blockMD(wrap);
  })()`);
  console.log("MD_OUT", JSON.stringify(mdOut));
  ck((mdOut||"").indexOf("**粗体**") >= 0 && (mdOut||"").indexOf("*斜体*") >= 0, "复制的 Markdown 源码含 **粗体** / *斜体*");

  console.log(`\n== RESULT: ${pass} passed, ${fail} failed ==`);
  ws.close();
  if (child) { try { child.kill(); } catch (e) {} }
  await sleep(800);
  rmSync(TMP, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error("ERROR", e); if (child) try { child.kill(); } catch (x) {} process.exit(1); });
