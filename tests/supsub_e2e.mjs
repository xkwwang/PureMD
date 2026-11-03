// -*- mode: js -*-
// 替换-上下标 e2e：验证「替换为上标 / 下标」能正确改 DOM、写入源文件（含 <sup>/<sub>），无高亮污染。
// 用一份独立 app 副本（PUREMD_EXE 指向），独立 APPDATA + 独立实例注册表，不碰用户实例。
import { spawn, execFileSync } from "child_process";
import { readFileSync, rmSync, mkdirSync, writeFileSync } from "fs";
import os from "os";
import path from "path";
import { setTimeout as sleep } from "timers/promises";

const WS = globalThis.WebSocket;
let pass = 0, fail = 0;
function check(c, m) { if (c) { pass++; console.log("PASS", m); } else { fail++; console.log("FAIL", m); } }

const EXE = process.env.PUREMD_EXE ||
  "D:\\00. APP\\PureMD\\md_preview_app\\PureMD\\PureMD.exe";
const INTERNAL = path.join(path.dirname(EXE), "_internal");
const INST_DIR = path.join(INTERNAL, "mdpreview", ".instances");
const SESS_DIR = path.join(INTERNAL, "mdpreview", ".sessions");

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
  const BASE = path.join(os.tmpdir(), "supsub_e2e_" + Date.now());
  mkdirSync(BASE, { recursive: true });
  const md = path.join(BASE, "doc.md");
  writeFileSync(md,
    "# 标题\n\n" +
    "苹果 苹果 苹果\n\n" +
    "水 水 土 土\n");
  const iso = path.join(BASE, "app"); mkdirSync(iso, { recursive: true });

  console.log("== launch doc.md ==");
  const p = await launchExe([md], 9261, iso);
  await sleep(1500);
  const cdp = await connect(9261);

  let ready = false;
  for (let i = 0; i < 40; i++) {
    ready = await cdp.eval("(()=>{var fr=document.querySelector('#views iframe');if(!fr||!fr.contentDocument)return false;var mb=fr.contentDocument.querySelector('.markdown-body');return !!mb && /苹果/.test(mb.textContent);})()");
    if (ready) break;
    await sleep(250);
  }
  check(ready, "iframe 正文（.markdown-body）已完整渲染");
  await sleep(400);

  // Ctrl+H 打开替换行
  await cdp.eval(`(()=>{var fr=document.querySelector('#views iframe');fr.contentDocument.dispatchEvent(new KeyboardEvent('keydown',{key:'h',ctrlKey:true,bubbles:true}));})()`);
  await sleep(400);
  const rrowOn = await cdp.eval("document.getElementById('findRrow').classList.contains('on')");
  check(rrowOn, "Ctrl+H 后替换行应展开");
  const hasBtns = await cdp.eval("!!document.getElementById('findSup') && !!document.getElementById('findSub')");
  check(hasBtns, "替换行应含「上标 X²」「下标 X₂」两个按钮");

  // ===== 场景 A：上标，留空“替换为”（原词加格式）=====
  console.log("== 上标：查找 苹果，替换为留空，全部替换为上标 ==");
  await cdp.eval(`(()=>{var i=document.getElementById('findInput');i.value='苹果';i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await sleep(300);
  const nA = await cdp.eval("document.querySelector('#views iframe').contentDocument.querySelectorAll('mark.pm-find').length");
  check(nA === 3, "上标前查找「苹果」应命中 3 处 (got " + nA + ")");
  // 不填“替换为”
  await cdp.eval(`document.getElementById('findSup').click()`);
  await sleep(150);
  const supOn = await cdp.eval("document.getElementById('findSup').classList.contains('on')");
  const subOff = await cdp.eval("!document.getElementById('findSub').classList.contains('on')");
  check(supOn && subOff, "点上标后上标按钮 on、下标按钮 off（互斥）");
  await cdp.eval(`document.getElementById('findReplAll').click()`);
  await sleep(300);
  const supDom = await cdp.eval("document.querySelector('#views iframe').contentDocument.querySelectorAll('sup').length");
  const supTxt = await cdp.eval("(()=>{var s=document.querySelector('#views iframe').contentDocument.querySelectorAll('sup');return s.length?Array.from(s).map(x=>x.textContent).join('|'):'';})()");
  check(supDom === 3, "全部替换后 DOM 应出现 3 个 <sup> (got " + supDom + ")");
  check(supTxt === "苹果|苹果|苹果", "上标内容应为原词「苹果」(got " + JSON.stringify(supTxt) + ")");
  const dirtyA = await cdp.eval("EDITED[activeTab().id] === true");
  check(dirtyA, "替换后应标记为未保存");

  // 保存 → 源文件含 <sup>苹果</sup>，无污染
  await cdp.eval("document.getElementById('saveBtn').click()");
  let savedA = "";
  for (let i = 0; i < 30; i++) {
    await sleep(300);
    try { savedA = readFileSync(md, "utf8"); } catch (e) {}
    if (/<sup>苹果<\/sup>/.test(savedA)) break;
  }
  check(/<sup>苹果<\/sup>/.test(savedA), "保存后源文件应含 <sup>苹果</sup>");
  check(!savedA.includes("==") && !savedA.includes("pm-find") && !savedA.toLowerCase().includes("<mark"), "源文件不应有高亮标记污染");

  // ===== 场景 B：下标，填“替换为”（原词改成 H2O 并加下标）=====
  console.log("== 下标：查找 水，替换为 H2O，全部替换为下标 ==");
  await cdp.eval(`(()=>{var i=document.getElementById('findInput');i.value='水';i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await sleep(300);
  const nB = await cdp.eval("document.querySelector('#views iframe').contentDocument.querySelectorAll('mark.pm-find').length");
  check(nB === 2, "下标前查找「水」应命中 2 处 (got " + nB + ")");
  await cdp.eval(`document.getElementById('findSub').click()`);
  await sleep(150);
  const subOn = await cdp.eval("document.getElementById('findSub').classList.contains('on')");
  const supOff = await cdp.eval("!document.getElementById('findSup').classList.contains('on')");
  check(subOn && supOff, "点下标后下标按钮 on、上标按钮 off（互斥）");
  await cdp.eval(`(()=>{document.getElementById('findReplace').value='H2O';})()`);
  await cdp.eval(`document.getElementById('findReplAll').click()`);
  await sleep(300);
  const subDom = await cdp.eval("document.querySelector('#views iframe').contentDocument.querySelectorAll('sub').length");
  const subTxt = await cdp.eval("(()=>{var s=document.querySelector('#views iframe').contentDocument.querySelectorAll('sub');return s.length?Array.from(s).map(x=>x.textContent).join('|'):'';})()");
  check(subDom === 2, "全部替换后 DOM 应出现 2 个 <sub> (got " + subDom + ")");
  check(subTxt === "H2O|H2O", "下标内容应为「H2O」(got " + JSON.stringify(subTxt) + ")");
  // 上标仍在（场景 A 的结果保留）
  const supStill = await cdp.eval("document.querySelector('#views iframe').contentDocument.querySelectorAll('sup').length");
  check(supStill === 3, "下标操作不应破坏已存在的 3 个上标 (got " + supStill + ")");

  // 保存 → 源文件同时含 sup + sub，无污染（验证已含 sup 的文档再次保存不丢）
  await cdp.eval("document.getElementById('saveBtn').click()");
  let savedB = "";
  for (let i = 0; i < 30; i++) {
    await sleep(300);
    try { savedB = readFileSync(md, "utf8"); } catch (e) {}
    if (/<sub>H2O<\/sub>/.test(savedB) && /<sup>苹果<\/sup>/.test(savedB)) break;
  }
  check(/<sub>H2O<\/sub>/.test(savedB), "保存后源文件应含 <sub>H2O</sub>");
  check(/<sup>苹果<\/sup>/.test(savedB), "再次保存后源文件仍应含 <sup>苹果</sup>（已含 sup 文档保存不丢）");
  check(!savedB.includes("==") && !savedB.includes("pm-find") && !savedB.toLowerCase().includes("<mark"), "最终源文件不应有高亮标记污染");

  console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
  cdp.close();
  killMine();
  try { rmSync(BASE, { recursive: true, force: true }); } catch (e) {}
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error("E2E ERROR", e); killMine(); process.exit(2); });
