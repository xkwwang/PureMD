// e2e：高亮按钮在非编辑态（只读）也可见可用；进入高亮模式后选中文字标注；删除标记。
import { spawn } from "child_process";
import { rmSync, mkdirSync, writeFileSync, cpSync, readFileSync, statSync } from "fs";
import os from "os";
import path from "path";
import { setTimeout as sleep } from "timers/promises";

const WS = globalThis.WebSocket;
const SRC = "D:\\00. APP\\PureMD\\md_preview_app\\PureMD";
const TMP = path.join(os.tmpdir(), "pm_hl_visible");
const EXE = path.join(TMP, "PureMD", "PureMD.exe");
const APPDATA = path.join(TMP, "appdata");
const FIX = path.join(TMP, "fix");
const DOC = path.join(FIX, "doc.md");
const PORT = 9370;
let pass = 0, fail = 0;
const ck = (c, m) => { if (c) { pass++; console.log("PASS", m); } else { fail++; console.log("FAIL", m); } };

rmSync(TMP, { recursive: true, force: true });
mkdirSync(APPDATA, { recursive: true }); mkdirSync(FIX, { recursive: true });
cpSync(SRC, path.join(TMP, "PureMD"), { recursive: true });
for (const d of [".instances", ".sessions"]) {
  const p = path.join(TMP, "PureMD", "_internal", "mdpreview", d);
  rmSync(p, { recursive: true, force: true }); mkdirSync(p, { recursive: true });
}
const MD = "# 标题\n\n这是第一段文字。\n\n这是第二段文字。\n";
writeFileSync(DOC, MD, "utf8");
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
    if (r.exceptionDetails) return { evalError: JSON.stringify(r.exceptionDetails).slice(0, 250) };
    return r.result.value;
  };
  for (let i = 0; i < 60; i++) {
    const ok = await J(`(function(){try{var f=document.querySelector('#views iframe');return !!(f&&f.contentDocument&&f.contentWindow.__pm);}catch(e){return false;}})()`);
    if (ok) break; await sleep(300);
  }
  const btnVisible = () => J(`(function(){var b=document.getElementById('hlChipBtn');var r=b.getBoundingClientRect();
    var fmt=document.getElementById('fmtBar');return b.parentElement.id!=='fmtBar' && r.width>0 && r.height>0 && getComputedStyle(b).display!=='none' && getComputedStyle(fmt).display==='none';})()`);
  const on = () => J(`document.getElementById('hlChipBtn').classList.contains('on')`);
  const clickBtn = () => J(`(function(){var b=document.getElementById('hlChipBtn');b.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));return true;})()`);

  const before = snap();
  ck(await J(`document.getElementById('editBtn').textContent.indexOf('编辑中')<0`), "初始：非编辑（只读）状态");
  ck(await btnVisible() === true, "只读态：高亮按钮可见（且不在隐藏的格式条里）");

  await clickBtn(); await sleep(200);
  ck(await on() === true, "只读态点按钮：进入高亮模式");
  await clickBtn(); await sleep(200);
  ck(await on() === false, "只读态再点按钮：退出高亮模式");
  await clickBtn(); await sleep(200);

  // 只读态选中文字 → 标注
  await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument;
    var p=d.querySelectorAll('.markdown-body p')[0],n=p.firstChild,s=d.getSelection(),r=d.createRange();
    r.setStart(n,0);r.setEnd(n,4);s.removeAllRanges();s.addRange(r);
    d.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));return true;})()`);
  await sleep(400);
  ck(await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');return f.contentDocument.querySelectorAll('mark.pm-hl[data-hid]').length>=1;})()`), "只读态高亮模式：选中文字生成本机标注");

  // 点高亮 → 整段选中 → Delete 删标记
  await clickBtn(); await sleep(150);
  await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument;
    d.querySelector('mark.pm-hl').dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));return true;})()`);
  await sleep(200);
  ck(await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument;var s=d.getSelection();var m=d.querySelector('mark.pm-hl');return !s.isCollapsed && s.toString()===m.textContent;})()`), "只读态点高亮：整段被选中");
  await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');f.contentDocument.dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',bubbles:true,cancelable:true}));return true;})()`);
  await sleep(300);
  ck(await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');return f.contentDocument.querySelectorAll('mark.pm-hl').length===0;})()`), "只读态 Delete：高亮标记被删除");

  const after = snap();
  ck(after.text === before.text && after.mtime === before.mtime, "全程只读标注：源文件未被写回");

  console.log(`\n== RESULT: ${pass} passed, ${fail} failed ==`);
  ws.close();
  if (child) { try { child.kill(); } catch (e) {} }
  await sleep(800);
  rmSync(TMP, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error("ERROR", e); if (child) try { child.kill(); } catch (x) {} process.exit(1); });
