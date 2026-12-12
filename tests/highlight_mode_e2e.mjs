// e2e：高亮按钮开关 / 点高亮整段选中 / Delete 删标记。
import { spawn } from "child_process";
import { rmSync, mkdirSync, writeFileSync, cpSync } from "fs";
import os from "os";
import path from "path";
import { setTimeout as sleep } from "timers/promises";

const WS = globalThis.WebSocket;
const SRC = "D:\\00. APP\\PureMD\\md_preview_app\\PureMD";
const TMP = path.join(os.tmpdir(), "pm_hl_new_e2e");
const EXE = path.join(TMP, "PureMD", "PureMD.exe");
const APPDATA = path.join(TMP, "appdata");
const FIX = path.join(TMP, "fix");
const DOC = path.join(FIX, "doc.md");
const PORT = 9369;
let pass = 0, fail = 0;
const ck = (c, m) => { if (c) { pass++; console.log("PASS", m); } else { fail++; console.log("FAIL", m); } };

rmSync(TMP, { recursive: true, force: true });
mkdirSync(APPDATA, { recursive: true }); mkdirSync(FIX, { recursive: true });
cpSync(SRC, path.join(TMP, "PureMD"), { recursive: true });
for (const d of [".instances", ".sessions"]) {
  const p = path.join(TMP, "PureMD", "_internal", "mdpreview", d);
  rmSync(p, { recursive: true, force: true }); mkdirSync(p, { recursive: true });
}
writeFileSync(DOC, "# 标题\n\n这是第一段文字。\n\n这是第二段文字。\n", "utf8");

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
  const on = () => J(`document.getElementById('hlChipBtn').classList.contains('on')`);
  const clickBtn = () => J(`(function(){var b=document.getElementById('hlChipBtn');b.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));return true;})()`);

  // 1) 点按钮开关
  ck(await on() === false, "初始：高亮模式关闭");
  await clickBtn(); await sleep(200);
  ck(await on() === true, "点一下按钮：进入高亮模式");
  await clickBtn(); await sleep(200);
  ck(await on() === false, "再点一下按钮：退出高亮模式");
  await clickBtn(); await sleep(200);
  ck(await on() === true, "第三次点：再次进入");

  // 2) ▾ 打开色板选颜色，不改变开关状态
  await J(`(function(){var c=document.querySelector('#hlChipBtn .hl-caret');c.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));return true;})()`);
  await sleep(150);
  ck(await J(`document.getElementById('hlPick').style.display==='block'`), "点 ▾ 打开色板");
  await J(`document.querySelector('#hlPick .hl-sw[data-c="r"]').click()`);
  await sleep(200);
  ck(await on() === true, "选色后模式仍保持开启（选色不改变开关）");
  ck(await J(`document.getElementById('hlChip').style.background.indexOf('255')>=0 || document.getElementById('hlChipBtn').title.indexOf('红')>=0`), "颜色已改为红色");

  // 3) 高亮模式下选中文字即标注
  await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument;
    var p=d.querySelectorAll('.markdown-body p')[0],n=p.firstChild,s=d.getSelection(),r=d.createRange();
    r.setStart(n,0);r.setEnd(n,4);s.removeAllRanges();s.addRange(r);
    d.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));return true;})()`);
  await sleep(400);
  ck(await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');return f.contentDocument.querySelectorAll('mark.pm-hl').length>=1;})()`), "高亮模式下选中文字 → 生成标注");

  // 4) 点高亮文字 → 整段被选中
  await clickBtn(); await sleep(150);  // 先退出高亮模式，避免误标注
  ck(await on() === false, "已退出高亮模式");
  await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument;
    var m=d.querySelector('mark.pm-hl');var r=document.createRange?null:null;
    m.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));return true;})()`);
  await sleep(250);
  const selInfo = await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument;var s=d.getSelection();
    var m=d.querySelector('mark.pm-hl');return {collapsed:s.isCollapsed,text:s.toString(),mark:m?m.textContent:''};})()`);
  console.log("SEL", JSON.stringify(selInfo));
  ck(selInfo.collapsed === false && selInfo.text === selInfo.mark, "点高亮文字 → 整段文字被选中");

  // 5) Delete 删除标记（文字保留）
  await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument;
    d.dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',bubbles:true,cancelable:true}));return true;})()`);
  await sleep(350);
  const afterDel = await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument;
    return {marks:d.querySelectorAll('mark.pm-hl').length,body:d.querySelector('.markdown-body').textContent.slice(0,40)};})()`);
  console.log("AFTER_DELETE", JSON.stringify(afterDel));
  ck(afterDel.marks === 0, "按 Delete → 高亮标记被删除");
  ck(afterDel.body.indexOf('这是第一段文字') >= 0, "删除标记后文字仍保留");

  // 6) 编辑态：==文字== 形态的高亮，点选 + Delete 后能正常写回源文件
  await J(`document.getElementById('editBtn').click()`);
  await sleep(400);
  await clickBtn(); await sleep(150);   // 开高亮模式
  await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument;
    var p=d.querySelectorAll('.markdown-body p')[1],n=p.firstChild,s=d.getSelection(),r=d.createRange();
    r.setStart(n,2);r.setEnd(n,6);s.removeAllRanges();s.addRange(r);
    d.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));return true;})()`);
  await sleep(400);
  ck(await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');return f.contentDocument.querySelectorAll('mark.pm-hl[data-c]').length>=1;})()`), "编辑态：选中文字生成 data-c 形态高亮");
  await clickBtn(); await sleep(150);
  await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument;
    d.querySelector('mark.pm-hl[data-c]').dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));return true;})()`);
  await sleep(200);
  await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument;
    d.dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',bubbles:true,cancelable:true}));return true;})()`);
  await sleep(300);
  ck(await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');return f.contentDocument.querySelectorAll('mark.pm-hl').length===0;})()`), "编辑态：Delete 删除 data-c 高亮标记");
  const rt = await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');var pm=f.contentWindow.__pm;var t=pm.buildText();return {eq:t===pm.baseText(),eqn:t===pm.baseText().replace(/\\r\\n/g,'\\n'),has:t.indexOf('==')>=0};})()`);
  console.log("EDIT_ROUNDTRIP", JSON.stringify(rt));
  ck(rt.has === false, "删除后 buildText 无残留 == 标记");

  console.log(`\n== RESULT: ${pass} passed, ${fail} failed ==`);
  ws.close();
  if (child) { try { child.kill(); } catch (e) {} }
  await sleep(800);
  rmSync(TMP, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error("ERROR", e); if (child) try { child.kill(); } catch (x) {} process.exit(1); });
