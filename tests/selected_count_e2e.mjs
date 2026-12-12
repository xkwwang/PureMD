// e2e：左下角「选中字数」——选中正文实时显示、取消归零、口径随字符/汉字切换。
import { spawn } from "child_process";
import { rmSync, mkdirSync, writeFileSync, cpSync } from "fs";
import os from "os";
import path from "path";
import { setTimeout as sleep } from "timers/promises";

const WS = globalThis.WebSocket;
const SRC = "D:\\00. APP\\PureMD\\md_preview_app\\PureMD";
const TMP = path.join(os.tmpdir(), "pm_selcount");
const EXE = path.join(TMP, "PureMD", "PureMD.exe");
const APPDATA = path.join(TMP, "appdata");
const FIX = path.join(TMP, "fix");
const DOC = path.join(FIX, "doc.md");
const PORT = 9371;
let pass = 0, fail = 0;
const ck = (c, m) => { if (c) { pass++; console.log("PASS", m); } else { fail++; console.log("FAIL", m); } };

rmSync(TMP, { recursive: true, force: true });
mkdirSync(APPDATA, { recursive: true }); mkdirSync(FIX, { recursive: true });
cpSync(SRC, path.join(TMP, "PureMD"), { recursive: true });
for (const d of [".instances", ".sessions"]) {
  const p = path.join(TMP, "PureMD", "_internal", "mdpreview", d);
  rmSync(p, { recursive: true, force: true }); mkdirSync(p, { recursive: true });
}
writeFileSync(DOC, "# 标题\n\n这是中文段落ABC123。\n\n第二段文字。\n", "utf8");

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
  const selText = () => J(`document.getElementById('sbSel').textContent`);
  const selectText = (start, end) => J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');var d=f.contentDocument;
    var p=d.querySelectorAll('.markdown-body p')[0],n=p.firstChild,s=d.getSelection(),r=d.createRange();
    r.setStart(n,${start});r.setEnd(n,${end});s.removeAllRanges();s.addRange(r);
    d.dispatchEvent(new Event('selectionchange',{bubbles:true}));return s.toString();})()`);

  ck(await J(`!!document.getElementById('sbSel')`), "左下角存在「选中字数」指示");
  ck((await selText()).indexOf("选中 0") >= 0, "初始无选区：显示 选中 0 字");

  const s1 = await selectText(0, 6);   // "这是中文段落" = 6 字
  await sleep(250);
  console.log("SELECT1", JSON.stringify({ s1, label: await selText() }));
  ck(s1 === "这是中文段落", "已选中 6 个汉字");
  ck((await selText()).indexOf("选中 6 字符") >= 0, "字符口径：显示 选中 6 字符");

  // 切到汉字口径
  await J(`document.getElementById('sbWords').click()`);
  await sleep(200);
  ck((await selText()).indexOf("选中 6 汉字") >= 0, "汉字口径：显示 选中 6 汉字");

  // 选中含英文数字："ABC123" 6 个非汉字
  const s2 = await selectText(6, 12);
  await sleep(250);
  console.log("SELECT2", JSON.stringify({ s2, label: await selText() }));
  ck(s2 === "ABC123", "已选中 ABC123");
  ck((await selText()).indexOf("选中 0 汉字") >= 0, "汉字口径下英文数字不计入：选中 0 汉字");

  await J(`document.getElementById('sbWords').click()`);
  await sleep(200);
  ck((await selText()).indexOf("选中 6 字符") >= 0, "切回字符口径：ABC123 计为 6 字符");

  // 取消选区
  await J(`(function(){var f=document.querySelector('#views iframe:not([style*="display: none"])');f.contentDocument.getSelection().removeAllRanges();f.contentDocument.dispatchEvent(new Event('selectionchange',{bubbles:true}));return true;})()`);
  await sleep(250);
  ck((await selText()).indexOf("选中 0") >= 0, "取消选区后归零");
  ck(await J(`!document.getElementById('sbSel').classList.contains('has-sel')`), "无选区时不高亮");

  console.log(`\n== RESULT: ${pass} passed, ${fail} failed ==`);
  ws.close();
  if (child) { try { child.kill(); } catch (e) {} }
  await sleep(800);
  rmSync(TMP, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error("ERROR", e); if (child) try { child.kill(); } catch (x) {} process.exit(1); });
