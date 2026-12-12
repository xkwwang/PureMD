// -*- mode: js -*-
// 回归：编辑相关操作不得把阅读位置重置到第一页。
// 覆盖 4 条路径：进入编辑（focus 自动滚动）、在当前位置打字（caret）、
// 保存后 pm.render() 重建 DOM、放弃修改 revertTab() 重建 DOM。
// 用复制的临时 exe + 独立 APPDATA + 独立 CDP 端口，不触碰用户正在用的实例。
import { spawn } from "child_process";
import { rmSync, mkdirSync, writeFileSync, cpSync } from "fs";
import os from "os";
import path from "path";
import { setTimeout as sleep } from "timers/promises";

const WS = globalThis.WebSocket;
const SRC = "D:\\00. APP\\PureMD\\md_preview_app\\PureMD";
const TMP = path.join(os.tmpdir(), "pm_editscroll_e2e");
const EXE = path.join(TMP, "PureMD", "PureMD.exe");
const APPDATA = path.join(TMP, "appdata");
const FIX = path.join(TMP, "fix");
const PORT = 9362;
let pass = 0, fail = 0;
const ck = (c, m) => { if (c) { pass++; console.log("PASS", m); } else { fail++; console.log("FAIL", m); } };

rmSync(TMP, { recursive: true, force: true });
mkdirSync(APPDATA, { recursive: true });
mkdirSync(FIX, { recursive: true });
cpSync(SRC, path.join(TMP, "PureMD"), { recursive: true });
for (const d of [".instances", ".sessions"]) {
  const p = path.join(TMP, "PureMD", "_internal", "mdpreview", d);
  rmSync(p, { recursive: true, force: true });
  mkdirSync(p, { recursive: true });
}
let text = "# 长文档标题\n\n";
for (let i = 1; i <= 120; i++) text += `这是第 ${i} 段正文，用来撑高页面以验证进入编辑模式时的阅读位置保持。地质与矿床学内容。\n\n`;
const DOC = path.join(FIX, "long.md");
writeFileSync(DOC, text, "utf8");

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
  child = spawn(EXE, [DOC], { env, stdio: "ignore" });
  const list = await fetchJSON(`http://127.0.0.1:${PORT}/json/list`);
  if (!list) throw new Error("no CDP");
  const page = list.find((p) => /PureMD/.test(p.title)) || list[0];
  const ws = new WS(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = {};
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending[m.id]) { pending[m.id](m.result); delete pending[m.id]; } };
  const send = (method, params) => new Promise((res) => { const i = ++id; pending[i] = res; ws.send(JSON.stringify({ id: i, method, params })); });
  const J = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300));
    return r.result.value;
  };
  const scrollY = () => J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');return f.contentWindow.pageYOffset;})()`);

  for (let i = 0; i < 60; i++) {
    const ok = await J(`(function(){try{var f=document.querySelector('#views iframe');return !!(f&&f.contentDocument&&f.contentWindow.__pm&&f.contentDocument.body.scrollHeight>2000);}catch(e){return false;}})()`);
    if (ok) break;
    await sleep(300);
  }
  // 滚到中部
  await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');f.contentWindow.scrollTo(0,2600);return true;})()`);
  await sleep(600);
  const before = await scrollY();
  console.log("BEFORE", before);

  await J(`document.getElementById('editBtn').click()`);
  await sleep(900);
  const after = await scrollY();
  console.log("AFTER_EDIT", after);
  ck(before > 1500, "已进入文档中段（before=" + before + "）");
  ck(Math.abs(after - before) <= 60, "点「编辑」后阅读位置保持（after=" + after + "）");
  ck(await J(`document.getElementById('editBtn').textContent.indexOf('编辑中')>=0`), "确实已进入编辑模式");
  ck(await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');return f.contentDocument.getElementById('content').getAttribute('contenteditable')==='true';})()`), "正文已可编辑");

  // 在当前位置打字：验证插入点没有落在文档开头（否则一打字就滚回第一页）
  await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');f.contentDocument.execCommand('insertText',false,'甲');return true;})()`);
  await sleep(400);
  const afterType = await scrollY();
  console.log("AFTER_TYPE", afterType);
  ck(Math.abs(afterType - before) <= 60, "在当前位置打字后仍停留在原处（" + afterType + "）");

  // 保存：pm.render() 会重建 DOM，验证 withScrollKept 生效
  await J(`document.getElementById('saveBtn').click()`);
  await sleep(1600);
  const afterSave = await scrollY();
  console.log("AFTER_SAVE", afterSave);
  ck(Math.abs(afterSave - before) <= 60, "保存并重渲染后仍停留在原处（" + afterSave + "）");

  // 放弃修改：revertTab() 也会重建 DOM
  await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');f.contentDocument.execCommand('insertText',false,'乙');return true;})()`);
  await sleep(300);
  await J(`document.getElementById('editBtn').click()`);
  await sleep(400);
  const btns = await J(`(function(){var b=document.querySelectorAll('#cfmBtns button');return [].map.call(b,function(x){return x.textContent;});})()`);
  console.log("CONFIRM_BUTTONS", JSON.stringify(btns));
  await J(`(function(){var b=document.querySelectorAll('#cfmBtns button');for(var i=0;i<b.length;i++){if(b[i].textContent.indexOf('放弃')>=0){b[i].click();return true;}}return false;})()`);
  await sleep(900);
  const afterDiscard = await scrollY();
  console.log("AFTER_DISCARD", afterDiscard);
  ck(Math.abs(afterDiscard - before) <= 60, "放弃修改重渲染后仍停留在原处（" + afterDiscard + "）");

  console.log(`\n== RESULT: ${pass} passed, ${fail} failed ==`);
  ws.close();
  if (child) { try { child.kill(); } catch (e) {} }
  await sleep(800);
  rmSync(TMP, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error("ERROR", e); if (child) try { child.kill(); } catch (x) {} process.exit(1); });
