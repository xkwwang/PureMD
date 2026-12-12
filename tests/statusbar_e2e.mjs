// -*- mode: js -*-
// 底部状态栏 e2e：页数 / 字数 / 专注模式 / 单页·双页 / 缩放（滑块+按钮+适应窗口）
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
const TMP = path.join(os.tmpdir(), "statusbar_e2e");
const EXE = path.join(TMP, "PureMD", "PureMD.exe");
const APPDATA = path.join(TMP, "appdata");
const FIX = path.join(TMP, "fix");
const PORT = 9344;

rmSync(TMP, { recursive: true, force: true });
mkdirSync(FIX, { recursive: true });
mkdirSync(APPDATA, { recursive: true });
cpSync(SRC, path.join(TMP, "PureMD"), { recursive: true });
// 一篇足够长的文档，确保能折出多「页」，便于验证滚动翻页
let body = "";
for (let i = 1; i <= 80; i++) body += `这是第 ${i} 段正文，用来撑高页面以触发多页与字数统计。矽卡岩矿床属于接触交代型。\n\n`;
const FIXTURE = path.join(FIX, "doc.md");
writeFileSync(FIXTURE, "# 长文档标题\n\n正文第一段。\n\n" + body, "utf8");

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

async function main() {
  killMine();
  const env = { ...process.env, APPDATA, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` };
  const proc = spawn(EXE, [FIXTURE], { env, detached: true, stdio: "ignore" });
  await fetchJSON(`http://127.0.0.1:${PORT}/json/list`);
  const cdp = await connect(PORT);
  await sleep(1400);

  // 等文档就绪
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try {
      ready = await cdp.eval(
        `(function(){ try{ var ifr=document.querySelector('#views iframe:not([style*="display: none"])');
           var d=ifr&&ifr.contentDocument; var mb=d&&d.querySelector('.markdown-body');
           return !!(mb && mb.textContent.length>50);}catch(e){return false;} })()`);
    } catch (e) {}
    if (ready) break;
    await sleep(300);
  }
  check(ready, "文档加载完成（标签 iframe 内 .markdown-body 有内容）");

  // 1) 状态栏基本元素都在
  const els = await cdp.eval(
    `['statusbar','sbPage','sbWords','sbFocus','sbSingle','sbTwo','zoomOutBtn','sbZoomSlider','zoomPct','zoomInBtn','fitBtn'].map(function(id){return !!document.getElementById(id);})`);
  check(els.every(Boolean), "状态栏 11 个控件齐全（页数/字数/专注/单双页/缩放/滑块/适应窗口）");

  // 2) 页数格式正确、总页数 >=1
  const pageTxt = await cdp.eval(`document.getElementById('sbPage').textContent`);
  const m = /^第 (\d+) 页 \/ 共 (\d+) 页$/.exec(pageTxt || "");
  check(!!m, "页数显示格式正确（" + pageTxt + "）");
  check(m && +m[2] >= 1, "总页数 >= 1");

  // 3) 字数：默认「字符数」，点一下切换为「汉字数」，再点一下切回
  const wordsTxt = await cdp.eval(`document.getElementById('sbWords').textContent`);
  const wm = /^(\d+) 个字符$/.exec(wordsTxt || "");
  check(wm && +wm[1] > 0, "字数统计为字符数且 > 0（" + wordsTxt + "）");
  const charCount = wm ? +wm[1] : 0;

  await cdp.eval(`document.getElementById('sbWords').click()`);
  await sleep(200);
  const hanTxt = await cdp.eval(`document.getElementById('sbWords').textContent`);
  const hm = /^(\d+) 个汉字$/.exec(hanTxt || "");
  check(hm && +hm[1] > 0, "点一下切换为汉字数且 > 0（" + hanTxt + "）");
  check(hm && charCount > +hm[1], "汉字数严格小于字符数（英文/数字/标点不计入汉字）");

  await cdp.eval(`document.getElementById('sbWords').click()`);
  await sleep(200);
  const backTxt = await cdp.eval(`document.getElementById('sbWords').textContent`);
  check(backTxt === wordsTxt, "再点一下切回字符数且数值不变（" + backTxt + "）");

  // 4) 滚动到底部 → 当前页推进（总页数不变）
  const total = m ? +m[2] : 0;
  await cdp.eval(
    `(function(){ var ifr=document.querySelector('#views iframe:not([style*="display: none"])');
       var w=ifr.contentWindow; w.scrollTo(0, 1e9); })()`);
  await sleep(400);
  const pageTxt2 = await cdp.eval(`document.getElementById('sbPage').textContent`);
  const m2 = /^第 (\d+) 页 \/ 共 (\d+) 页$/.exec(pageTxt2 || "");
  check(m2 && total === +m2[2], "滚动后总页数稳定不变（仍为 " + total + "）");
  check(m2 && +m2[1] > 1, "滚动到底部后当前页推进（" + pageTxt2 + "）");

  // 5) 双页浏览：切换后正文容器加 .two-page，按钮高亮
  await cdp.eval(`document.getElementById('sbTwo').click()`);
  await sleep(200);
  const twoCls = await cdp.eval(
    `(function(){ var ifr=document.querySelector('#views iframe:not([style*="display: none"])');
       var mb=ifr.contentDocument.querySelector('.markdown-body');
       return mb.classList.contains('two-page'); })()`);
  const twoOn = await cdp.eval(`document.getElementById('sbTwo').classList.contains('on')`);
  check(twoCls === true, "双页模式：正文容器加 .two-page 类（双栏排版）");
  check(twoOn === true, "双页按钮高亮（on）");

  // 6) 单页浏览：移除 .two-page
  await cdp.eval(`document.getElementById('sbSingle').click()`);
  await sleep(200);
  const singleCls = await cdp.eval(
    `(function(){ var ifr=document.querySelector('#views iframe:not([style*="display: none"])');
       var mb=ifr.contentDocument.querySelector('.markdown-body');
       return !mb.classList.contains('two-page'); })()`);
  const singleOn = await cdp.eval(`document.getElementById('sbSingle').classList.contains('on')`);
  check(singleCls === true, "切回单页：移除 .two-page 类");
  check(singleOn === true, "单页按钮高亮（on）");

  // 7) 专注模式：隐藏 #chrome；再点恢复；Esc 也能退出
  await cdp.eval(`document.getElementById('sbFocus').click()`);
  await sleep(200);
  const focus1 = await cdp.eval(
    `({body: document.body.classList.contains('focus-mode'),
        chromeHidden: getComputedStyle(document.getElementById('chrome')).display === 'none',
        btn: document.getElementById('sbFocus').classList.contains('on')})`);
  check(focus1.body && focus1.chromeHidden && focus1.btn, "专注模式：隐藏顶部栏且按钮高亮");
  // Esc 退出（焦点在正文 iframe 内时由 ensureZoomWired 兜底；焦点在父 UI 时由 document 级监听兜底）
  await cdp.eval(
    `(function(){ var ifr=document.querySelector('#views iframe:not([style*="display: none"])');
       ifr.contentDocument.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); })()`);
  await sleep(200);
  const focus2 = await cdp.eval(`document.body.classList.contains('focus-mode')`);
  check(focus2 === false, "Esc 退出专注模式（正文内）");
  // 再点一次恢复（确保 toggle 可靠）
  await cdp.eval(`document.getElementById('sbFocus').click()`);
  await sleep(150);
  const focus3 = await cdp.eval(`document.body.classList.contains('focus-mode')`);
  await cdp.eval(`document.getElementById('sbFocus').click()`); // 关掉，避免影响后续
  await sleep(150);
  check(focus3 === true, "再次点击进入专注模式（toggle 可靠）");

  // 8) 缩放：点 − 缩小 → zoomPct 下降、滑块同步；点 + 放大 → zoomPct 上升
  const zBefore = await cdp.eval(`document.getElementById('zoomPct').textContent`);
  await cdp.eval(`document.getElementById('zoomOutBtn').click()`);
  await sleep(150);
  const zAfterOut = await cdp.eval(
    `({pct:document.getElementById('zoomPct').textContent,
        sl:document.getElementById('sbZoomSlider').value})`);
  check(parseInt(zAfterOut.pct) < parseInt(zBefore), `点 − 缩小：百分比下降（${zBefore} → ${zAfterOut.pct}）`);
  check(parseInt(zAfterOut.sl) === parseInt(zAfterOut.pct.replace('%','')), "缩放滑块与百分比同步（" + zAfterOut.sl + "）");
  await cdp.eval(`document.getElementById('zoomInBtn').click()`);
  await sleep(150);
  const zAfterIn = await cdp.eval(`document.getElementById('zoomPct').textContent`);
  check(parseInt(zAfterIn) === parseInt(zBefore), `点 + 放大：回到初始 ${zBefore}（现为 ${zAfterIn}）`);

  // 9) 拖动滑块 → 直接设字号
  await cdp.eval(
    `(function(){var s=document.getElementById('sbZoomSlider');s.value='200';s.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await sleep(150);
  const zSlider = await cdp.eval(`document.getElementById('zoomPct').textContent`);
  check(zSlider === "200%", "拖动滑块到 200 → 百分比变 200%（" + zSlider + "）");
  // 复位到 100
  await cdp.eval(
    `(function(){var s=document.getElementById('sbZoomSlider');s.value='100';s.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await sleep(150);

  // 10) 适应窗口：点击后按钮 on；再点 off
  await cdp.eval(`document.getElementById('fitBtn').click()`);
  await sleep(200);
  const fitOn = await cdp.eval(`document.getElementById('fitBtn').classList.contains('on')`);
  check(fitOn === true, "适应窗口：按钮高亮（on）");
  await cdp.eval(`document.getElementById('fitBtn').click()`);
  await sleep(150);
  const fitOff = await cdp.eval(`document.getElementById('fitBtn').classList.contains('on')`);
  check(fitOff === false, "再次点击关闭适应窗口");

  cdp.close();
  await sleep(300);
  killMine();
  await sleep(300);
  rmSync(TMP, { recursive: true, force: true });
  console.log(`\n== RESULT: ${pass} passed, ${fail} failed ==`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error("ERROR", e); killMine(); process.exit(1); });
