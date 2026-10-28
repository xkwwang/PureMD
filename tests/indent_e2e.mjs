// -*- mode: js -*-
// 首行缩进功能 e2e：隔离副本 + 独立 APPDATA + 独立 CDP 端口，绝不碰用户正在用的真实实例。
import { spawn, execFileSync } from "child_process";
import { existsSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "fs";
import os from "os";
import path from "path";
import { setTimeout as sleep } from "timers/promises";

const WS = globalThis.WebSocket;
let pass = 0, fail = 0;
function check(cond, msg) { if (cond) { pass++; console.log("PASS", msg); } else { fail++; console.log("FAIL", msg); } }

const TMP = path.join(os.tmpdir(), "indent_e2e");
const EXE = path.join(TMP, "PureMD", "PureMD.exe");
const DOC = path.join(TMP, "fix", "doc.md");
const ISO = path.join(TMP, "app");
const INTERNAL = path.join(path.dirname(EXE), "_internal");
const INST_DIR = path.join(INTERNAL, "mdpreview", ".instances");
const SESS_DIR = path.join(INTERNAL, "mdpreview", ".sessions");
const CFG = path.join(ISO, "PureMD", "config.json");

async function fetchJSON(url) {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(url); if (r.ok) return await r.json(); } catch (e) {}
    await sleep(250);
  }
  return null;
}
async function connect(port) {
  const list = await fetchJSON(`http://127.0.0.1:${port}/json/list`);
  if (!list) throw new Error("no CDP at " + port);
  const page = list.find(p => /PureMD/.test(p.title)) || list[0];
  const ws = new WS(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = {};
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending[m.id]) { pending[m.id](m.result); delete pending[m.id]; } };
  const send = (method, params) => new Promise((res) => { const i = ++id; pending[i] = res; ws.send(JSON.stringify({ id: i, method, params })); });
  return {
    eval: async (expr) => {
      const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
      return r.result.value;
    },
    close: () => ws.close(),
  };
}
function killMine() {
  try {
    const exep = EXE.replace(/\//g, "\\");
    execFileSync("powershell", ["-NoProfile", "-Command",
      `$p='${exep.replace(/'/g, "''")}';` +
      `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $p } | ` +
      `ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`],
      { stdio: "ignore", timeout: 15000 });
  } catch (e) {}
}
async function launchExe(args, cdpPort, appdata) {
  const env = { ...process.env, APPDATA: appdata, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${cdpPort}` };
  const p = spawn(EXE, args, { env, detached: true, stdio: "ignore" });
  await fetchJSON(`http://127.0.0.1:${cdpPort}/json/list`);
  return p;
}

async function main() {
  killMine();
  await sleep(800);
  try { rmSync(INST_DIR, { recursive: true, force: true }); } catch (e) {}
  try { rmSync(SESS_DIR, { recursive: true, force: true }); } catch (e) {}

  console.log("== launch doc.md (isolated copy) ==");
  const p = await launchExe([DOC], 9261, ISO);
  await sleep(1500);
  const cdp = await connect(9261);

  // 等正文渲染完整（含第二段斑岩文字）
  let ready = false;
  for (let i = 0; i < 40; i++) {
    ready = await cdp.eval("(()=>{var fr=document.querySelector('#views iframe');if(!fr||!fr.contentDocument)return false;var mb=fr.contentDocument.querySelector('.markdown-body');return !!mb && /斑岩/.test(mb.textContent);})()");
    if (ready) break;
    await sleep(250);
  }
  check(ready, "iframe 正文（.markdown-body）已完整渲染");

  const ti = (sel) => `(()=>{var fr=document.querySelector('#views iframe');var el=fr.contentDocument.querySelector(${JSON.stringify(sel)});return el?getComputedStyle(el).textIndent:'NONE';})()`;
  const hasClass = `(()=>{var fr=document.querySelector('#views iframe');var mb=fr.contentDocument.querySelector('.markdown-body');return mb?mb.classList.contains('indent-first'):false;})()`;
  const btnOn = `document.getElementById('indentBtn').classList.contains('on')`;
  const btnExists = `!!document.getElementById('indentBtn')`;

  check(await cdp.eval(btnExists), "工具栏存在「缩进」按钮 (#indentBtn)");
  check(!(await cdp.eval(btnOn)), "初始状态按钮不高亮");

  const indent0 = await cdp.eval(ti(".markdown-body > p"));
  check(indent0 === "0px" || indent0 === "0" || indent0 === "normal", "初始正文段落 text-indent 应为 0（无缩进）—— got " + indent0);
  check(!(await cdp.eval(hasClass)), "初始 .markdown-body 不应带 indent-first");

  console.log("== 点击「缩进」 ==");
  await cdp.eval("document.getElementById('indentBtn').click()");
  await sleep(500);

  const indent1 = await cdp.eval(ti(".markdown-body > p"));
  check(indent1 === "28px" || parseFloat(indent1) > 20, "开启后正文首行应缩进 2em(≈28px) —— got " + indent1);
  check(await cdp.eval(hasClass), "开启后 .markdown-body 应带 indent-first");
  check(await cdp.eval(btnOn), "开启后按钮应高亮 (.on)");

  // 列表项不应缩进（> p 作用域外）
  const liIndent = await cdp.eval(ti(".markdown-body li"));
  check(liIndent === "0px" || liIndent === "0" || liIndent === "normal", "列表项 text-indent 应保持 0（不被误缩进）—— got " + liIndent);

  // 配置持久化：config.json 应记录该文件路径
  await sleep(400);
  let cfgOk = false, cfgKey = "";
  try {
    if (existsSync(CFG)) {
      const cfg = JSON.parse(readFileSync(CFG, "utf8"));
      const ip = cfg.indent_paths || {};
      for (const k in ip) { if (k.replace(/\\/g, "/").endsWith("doc.md") && ip[k] === true) { cfgOk = true; cfgKey = k; } }
    }
  } catch (e) {}
  check(cfgOk, "config.json 应按文件路径记录 indent_paths=true —— key=" + cfgKey);

  console.log("== 再次点击「缩进」（关闭）==");
  await cdp.eval("document.getElementById('indentBtn').click()");
  await sleep(500);
  const indent2 = await cdp.eval(ti(".markdown-body > p"));
  check(!(await cdp.eval(hasClass)), "关闭后 .markdown-body 应移除 indent-first");
  check(!(await cdp.eval(btnOn)), "关闭后按钮不高亮");
  check(indent2 === "0px" || indent2 === "0" || indent2 === "normal", "关闭后正文 text-indent 回到 0 —— got " + indent2);

  // 关闭后该路径应从 indent_paths 移除
  await sleep(300);
  let removed = true;
  try {
    if (existsSync(CFG)) {
      const cfg = JSON.parse(readFileSync(CFG, "utf8"));
      const ip = cfg.indent_paths || {};
      for (const k in ip) { if (k.replace(/\\/g, "/").endsWith("doc.md") && ip[k] === true) removed = false; }
    }
  } catch (e) {}
  check(removed, "关闭后 config.json 不应再记录该文件的 indent_paths=true");

  console.log("== 重新开启并验证「重启后自动恢复」==");
  await cdp.eval("document.getElementById('indentBtn').click()"); // 置为开并写入 config
  await sleep(500);
  cdp.close();
  await sleep(300);
  killMine();
  await sleep(800);
  // 用同一 ISO（config.json 仍在）重启同一文档，验证无需再点按钮即自动缩进
  const p2 = await launchExe([DOC], 9261, ISO);
  await sleep(1500);
  const cdp2 = await connect(9261);
  let ready2 = false;
  for (let i = 0; i < 40; i++) {
    ready2 = await cdp2.eval("(()=>{var fr=document.querySelector('#views iframe');if(!fr||!fr.contentDocument)return false;var mb=fr.contentDocument.querySelector('.markdown-body');return !!mb && /斑岩/.test(mb.textContent);})()");
    if (ready2) break;
    await sleep(250);
  }
  check(ready2, "重启后正文已渲染");
  const indentR = await cdp2.eval(ti(".markdown-body > p"));
  check(indentR === "28px" || parseFloat(indentR) > 20, "重启后应按 config 自动缩进（无需再点按钮）—— got " + indentR);
  check(await cdp2.eval(btnOn), "重启后按钮应自动高亮 (.on)");
  cdp2.close();
  await sleep(300);
  killMine();

  console.log(`\n== RESULT: ${pass} passed, ${fail} failed ==`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error("ERROR", e); killMine(); process.exit(2); });
