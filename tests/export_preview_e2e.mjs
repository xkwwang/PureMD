// -*- mode: js -*-
// 导出 Word 预览界面 e2e：验证「左设置 + 右 A4 拟真预览」对话框
//   1) 菜单「导出 Word」能弹出预览对话框，预览内容取自当前文档
//   2) 缩进默认跟随当前文档的「缩进」开关
//   3) 字体 / 字号 / 纸张方向 / 页边距 / 缩放 改变时右侧 A4 纸实时联动
//   4) 缩进只作用于正文顶层段落（列表/引用不受影响）
// 用复制的临时 exe + 独立 APPDATA + 独立 CDP 端口，不触碰用户正在用的实例。
import { spawn, execFileSync } from "child_process";
import { rmSync, mkdirSync, writeFileSync, cpSync } from "fs";
import os from "os";
import path from "path";
import { setTimeout as sleep } from "timers/promises";

const WS = globalThis.WebSocket;
let pass = 0, fail = 0;
function check(cond, msg) { if (cond) { pass++; console.log("PASS", msg); } else { fail++; console.log("FAIL", msg); } }

const SRC = "D:\\00. APP\\PureMD\\md_preview_app\\PureMD";
const TMP = path.join(os.tmpdir(), "expprev_e2e");
const EXE = path.join(TMP, "PureMD", "PureMD.exe");
const APPDATA = path.join(TMP, "appdata");
const FIX = path.join(TMP, "fix");
const PORT = 9333;

rmSync(TMP, { recursive: true, force: true });
mkdirSync(FIX, { recursive: true });
mkdirSync(APPDATA, { recursive: true });
cpSync(SRC, path.join(TMP, "PureMD"), { recursive: true });
const FIXTURE = path.join(FIX, "doc.md");
writeFileSync(FIXTURE,
  "# 标题一\n\n正文段落一，用来验证导出预览。\n\n正文段落二。\n\n- 列表项一\n\n> 引用块。\n", "utf8");

// 关键：清掉从原目录复制来的实例注册表 / 会话。
// 否则临时 exe 会发现"已有实例"（用户正在跑的那个），把文档并入它之后自己退出，
// 本机就没有可连的 CDP 页面了。清干净后临时 exe 才是独立实例。
for (const d of [".instances", ".sessions"]) {
  const p = path.join(TMP, "PureMD", "_internal", "mdpreview", d);
  rmSync(p, { recursive: true, force: true });
  mkdirSync(p, { recursive: true });
}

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

async function waitDoc(cdp) {
  for (let i = 0; i < 60; i++) {
    try {
      const ok = await cdp.eval(
        `(function(){ try{ var ifr=document.querySelector('#views iframe:not([style*="display: none"])');
           var d=ifr&&ifr.contentDocument; var mb=d&&d.querySelector('.markdown-body');
           return !!(mb && mb.textContent.length>5);}catch(e){return false;} })()`);
      if (ok) return true;
    } catch (e) {}
    await sleep(300);
  }
  return false;
}

async function main() {
  killMine();
  const env = { ...process.env, APPDATA, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` };
  const proc = spawn(EXE, [FIXTURE], { env, detached: true, stdio: "ignore" });
  await fetchJSON(`http://127.0.0.1:${PORT}/json/list`);
  const cdp = await connect(PORT);
  await sleep(1200);

  const ready = await waitDoc(cdp);
  check(ready, "文档加载完成（标签 iframe 内 .markdown-body 有内容）");

  // 打开当前文档的「缩进」开关（预览里的缩进应跟随此状态）
  await cdp.eval(`document.getElementById('indentBtn').click()`);
  await sleep(200);

  // 菜单：导出 → 导出 Word → 弹出预览对话框
  await cdp.eval(`document.getElementById('exportBtn').click()`);
  await sleep(150);
  await cdp.eval(`document.getElementById('expWord').click()`);
  await sleep(400);

  const shown = await cdp.eval(`document.getElementById('expPrev').style.display`);
  check(shown === "flex", "点「导出 Word」弹出预览对话框（#expPrev display=flex）");

  const hasContent = await cdp.eval(
    `(function(){ var c=document.getElementById('epContent');
       return !!(c && c.textContent.indexOf('正文段落一')>=0); })()`);
  check(hasContent, "预览内容取自当前文档（含正文段落一）");

  const indentFollow = await cdp.eval(`document.getElementById('epIndent').checked`);
  check(indentFollow === true, "缩进默认跟随当前文档的「缩进」开关");

  const indentCls = await cdp.eval(`document.getElementById('epPaper').classList.contains('indent')`);
  check(indentCls === true, "A4 纸已应用首行缩进类");

  // 缩进只作用于正文顶层段落：正文 p 有 text-indent，列表/引用内 p 没有
  const indentScope = await cdp.eval(
    `(function(){ var pap=document.getElementById('epPaper');
       var ps=pap.querySelectorAll('.ep-content > p');
       var lis=pap.querySelectorAll('.ep-content li p, .ep-content blockquote p');
       var bodyInd = ps.length? getComputedStyle(ps[0]).textIndent : null;
       var otherInd = lis.length? getComputedStyle(lis[0]).textIndent : null;
       return {body: bodyInd, other: otherInd, nBody: ps.length, nOther: lis.length}; })()`);
  check(/px$/.test(indentScope.body) && parseFloat(indentScope.body) > 0,
        "正文顶层段落有首行缩进（" + indentScope.body + "）");
  check(indentScope.nOther === 0 || parseFloat(indentScope.other) === 0,
        "列表/引用内段落不缩进（" + (indentScope.other || "无此类段落") + "）");

  // 字体
  await cdp.eval(`(function(){var e=document.getElementById('epFont');e.value='黑体';e.dispatchEvent(new Event('change'));})()`);
  const ff = await cdp.eval(`document.getElementById('epPaper').style.fontFamily`);
  check(/黑体/.test(ff), "正文字体改为黑体后预览联动（" + ff + "）");

  // 字号
  await cdp.eval(`(function(){var e=document.getElementById('epSize');e.value='14';e.dispatchEvent(new Event('change'));})()`);
  const fs2 = await cdp.eval(`document.getElementById('epPaper').style.fontSize`);
  check(fs2 === "14pt", "正文字号改为 14pt 后预览联动（" + fs2 + "）");

  // 纸张方向
  await cdp.eval(`(function(){var e=document.getElementById('epOrient');e.value='landscape';e.dispatchEvent(new Event('change'));})()`);
  const land = await cdp.eval(
    `(function(){var p=document.getElementById('epPaper');
       return {cls:p.classList.contains('landscape'), w:getComputedStyle(p).width}; })()`);
  check(land.cls === true, "纸张方向改横向后加 landscape 类");
  check(parseFloat(land.w) > 900, "横向 A4 纸变宽（" + land.w + "）");

  // 页边距
  await cdp.eval(`(function(){var e=document.getElementById('epMargin');e.value='narrow';e.dispatchEvent(new Event('change'));})()`);
  const pad = await cdp.eval(`document.getElementById('epPaper').style.padding`);
  check(pad === "12.7mm", "页边距改窄后预览联动（padding=" + pad + "）");

  // 缩放
  await cdp.eval(`(function(){var e=document.getElementById('epZoom');e.value='100';e.dispatchEvent(new Event('change'));})()`);
  const zoom = await cdp.eval(`document.getElementById('epPaper').style.zoom`);
  check(zoom === "1", "缩放改 100% 后 zoom=1（" + zoom + "）");
  await cdp.eval(`(function(){var e=document.getElementById('epZoom');e.value='fit';e.dispatchEvent(new Event('change'));})()`);
  const zoom2 = await cdp.eval(`document.getElementById('epPaper').style.zoom`);
  check(parseFloat(zoom2) > 0 && parseFloat(zoom2) < 1.4, "缩放改适应宽度后自动计算（zoom=" + zoom2 + "）");

  // 取消缩进
  await cdp.eval(`(function(){var e=document.getElementById('epIndent');e.checked=false;e.dispatchEvent(new Event('change'));})()`);
  const noIndent = await cdp.eval(`document.getElementById('epPaper').classList.contains('indent')`);
  check(noIndent === false, "取消缩进勾选后预览取消首行缩进");

  // 关闭
  await cdp.eval(`document.getElementById('expPrevClose').click()`);
  const closed = await cdp.eval(`document.getElementById('expPrev').style.display`);
  check(closed === "none", "点关闭按钮后预览对话框关闭");

  // ---- PDF 模式：同一个预览界面，标题/按钮随模式切换 ----
  // 注意：这里只验证界面，绝不点「导出 PDF…」按钮，否则会弹出原生保存对话框把测试挂住。
  await cdp.eval(`document.getElementById('exportBtn').click()`);
  await sleep(150);
  await cdp.eval(`document.getElementById('expPdf').click()`);
  await sleep(400);
  const pdfShown = await cdp.eval(`document.getElementById('expPrev').style.display`);
  check(pdfShown === "flex", "点「导出 PDF」也弹出同一个预览对话框");
  const pdfTitle = await cdp.eval(`document.querySelector('.exp-title').textContent`);
  check(pdfTitle === "导出 PDF", "对话框标题变为「导出 PDF」（实际：" + pdfTitle + "）");
  const pdfBtn = await cdp.eval(`document.getElementById('epExport').textContent`);
  check(pdfBtn === "导出 PDF…", "主按钮变为「导出 PDF…」（实际：" + pdfBtn + "）");
  const pdfContent = await cdp.eval(
    `document.getElementById('epContent').textContent.indexOf('正文段落一')>=0`);
  check(pdfContent, "PDF 模式预览内容同样取自当前文档");
  await cdp.eval(`document.getElementById('expPrevClose').click()`);

  await cdp.eval(`document.getElementById('exportBtn').click()`);
  await sleep(150);
  await cdp.eval(`document.getElementById('expWord').click()`);
  await sleep(300);
  const wTitle = await cdp.eval(`document.querySelector('.exp-title').textContent`);
  const wBtn = await cdp.eval(`document.getElementById('epExport').textContent`);
  check(wTitle === "导出 Word" && wBtn === "导出 Word…",
        "切回「导出 Word」时标题与按钮文案复原（" + wTitle + " / " + wBtn + "）");
  await cdp.eval(`document.getElementById('expPrevClose').click()`);

  cdp.close();
  await sleep(300);
  killMine();
  await sleep(300);
  rmSync(TMP, { recursive: true, force: true });
  console.log(`\n== RESULT: ${pass} passed, ${fail} failed ==`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error("ERROR", e); killMine(); process.exit(1); });
