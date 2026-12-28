// FluentRead 桌面壳：把插件本体（wxt 构建产物 chrome-mv3）加载进 Electron，
// 直接打开扩展的文档翻译独立页 document.html，PDF 翻译行为与浏览器插件完全一致。
const { app, BrowserWindow, shell, session, dialog, protocol } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { BRAND, OLD_NAMES, THEME_CSS, BRAND_JS } = require('./brand.cjs');

// 应用名必须纯 ASCII：Electron 会把 app.name（打包态取 package.json 的
// productName "TranslateDoc 文档翻译"）拼进 navigator.userAgent，而插件构造
// OpenAI 请求头时把 UA 写入 user-agent 头，HTTP Header 仅允许 ISO-8859-1，
// 中文字符导致 `Failed to construct 'Headers'`，翻译请求根本发不出去。
app.name = BRAND;

// 启动耗时诊断（仅日志）：定位“启动慢”在哪个阶段（进程拉起→ready→扩展加载→页面完成）
const T_BOOT = Date.now();
const tlog = (label) => console.log(`[boot] +${Date.now() - T_BOOT}ms ${label}`);

// OCR 模型内置分发：扫描版 PDF 的本地 PaddleOCR 需在线下载 3 个模型（约 31MB，
// huggingface/hf-mirror），网络不佳时“正在识别文字 0/N 页”会永久卡住。
// 壳把模型随包分发（resources/ocr-models），注册 fdocr:// 协议并把模型下载请求
// 重定向到本地文件。插件对下载结果做 SHA-256 校验并以规范 URL 写缓存，兼容无感。
const OCR_MODEL_ROOTS = [
  'https://huggingface.co/snowfluke/ppu-paddle-ocr-models/resolve/',
  'https://hf-mirror.com/snowfluke/ppu-paddle-ocr-models/resolve/',
];
function ocrModelsDir() {
  const candidates = [
    path.join(process.resourcesPath || '', 'ocr-models'),
    path.resolve(__dirname, 'ocr-models'),
  ];
  for (const dir of candidates) {
    if (dir && fs.existsSync(path.join(dir, 'detection'))) return dir;
  }
  return null;
}
// 特权 scheme 注册必须在 app ready 之前
protocol.registerSchemesAsPrivileged([{
  scheme: 'fdocr',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
}]);
function serveOcrModel(request) {
  const dir = ocrModelsDir();
  if (!dir) return new Response('missing', { status: 503 });
  // fdocr://ocr/<相对路径>（standard scheme 下 host=ocr、pathname=/相对路径）
  const rel = decodeURIComponent(new URL(request.url).pathname.replace(/^\//, ''));
  const file = path.join(dir, rel);
  if (!file.startsWith(dir + path.sep) || !fs.existsSync(file)) return new Response('not found', { status: 404 });
  const stat = fs.statSync(file);
  const headers = { 'Content-Type': 'application/octet-stream', 'Accept-Ranges': 'bytes' };
  const range = request.headers.get('range');
  const m = range && /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
  if (m && (m[1] || m[2])) {
    const start = m[1] ? parseInt(m[1], 10) : Math.max(0, stat.size - parseInt(m[2], 10));
    const end = m[1] && m[2] ? Math.min(parseInt(m[2], 10), stat.size - 1) : stat.size - 1;
    if (start >= stat.size || end < start) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } });
    }
    const chunk = fs.readFileSync(file).subarray(start, end + 1);
    return new Response(chunk, {
      status: 206,
      headers: { ...headers, 'Content-Length': String(chunk.byteLength), 'Content-Range': `bytes ${start}-${end}/${stat.size}` },
    });
  }
  return new Response(fs.readFileSync(file), { status: 200, headers: { ...headers, 'Content-Length': String(stat.size) } });
}
function attachOcrModelInterceptor() {
  if (!ocrModelsDir()) return;
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: OCR_MODEL_ROOTS.map((root) => `${root}*`) },
    (details, callback) => {
      for (const root of OCR_MODEL_ROOTS) {
        if (details.url.startsWith(root)) {
          // 去掉 .../resolve/<commitHash>/ 段，映射为 fdocr://ocr/<相对路径>
          const afterCommit = details.url.slice(root.length).replace(/^[^/]+\//, '');
          callback({ redirectURL: `fdocr://ocr/${afterCommit}` });
          return;
        }
      }
      callback({});
    },
  );
}

// 页面标题里的旧品牌统一换成壳品牌
function brandTitle(title) {
  let out = String(title || '');
  for (const name of OLD_NAMES) out = out.split(name).join(BRAND);
  return out || `${BRAND} · 文档翻译`;
}

// 对任意文档/设置窗口注入品牌定制与 tabs 兜底。
// 注意：webContents 无 dom-content-loaded 事件，正确事件是 dom-ready；
// 另加延时重试兜底（监听错过 / Vue 晚渲染），run 内注入逻辑可重复执行。
function decorate(contents) {
  const run = () => {
    if (contents.isDestroyed()) return;
    contents.insertCSS(THEME_CSS).catch(() => {});
    contents.executeJavaScript(BRAND_JS).catch(() => {});
  };
  contents.on('dom-ready', run);
  contents.on('did-finish-load', run);
  contents.on('did-navigate-in-page', run);
  for (const ms of [600, 1800, 3500, 6000, 10000]) setTimeout(run, ms);
  contents.on('page-title-updated', (event) => {
    event.preventDefault();
    const browserWindow = contents.getWindow ? contents.getWindow() : null;
    if (browserWindow) browserWindow.setTitle(brandTitle(event.title));
  });
}

// 开发态用仓库 out/chrome-mv3；打包态用 resources/extension（electron-builder extraResources）
function extensionDir() {
  const candidates = [
    path.join(process.resourcesPath || '', 'extension'),
    path.resolve(__dirname, '../../.output/chrome-mv3'),
  ];
  for (const dir of candidates) {
    if (dir && fs.existsSync(path.join(dir, 'manifest.json'))) return dir;
  }
  return null;
}

async function boot(win) {
  const dir = extensionDir();
  if (!dir) {
    dialog.showErrorBox(`${BRAND} 启动失败`, '未找到扩展构建产物，请先在仓库根目录执行 pnpm build。');
    app.quit();
    return;
  }
  tlog('loadExtension start');
  // 允许扩展访问本地文件（file:// 打开 PDF 场景）
  const ext = await session.defaultSession.loadExtension(dir, { allowFileAccess: true });
  tlog('loadExtension done');
  extId = ext.id;
  win.webContents.once('dom-ready', () => tlog('document dom-ready'));
  win.webContents.once('did-finish-load', () => tlog('document finish-load'));
  win.loadURL(`chrome-extension://${ext.id}/document.html`);
}

// 离线版默认服务：启动后开一个隐藏 options 窗口，brand.cjs 的 applyProviderSeed
// 会走插件“＋自定义服务”对话框自动创建局域网模型并设为默认，完成后销毁窗口。
// 幂等由注入层保证（目录已有同名服务即 skip），窗口通常存活数秒。
let extId = null;
function startSeedWindow() {
  if (!extId) return;
  let seedWin;
  try {
    seedWin = new BrowserWindow({
      show: false,
      width: 1200,
      height: 800,
      webPreferences: { contextIsolation: true, sandbox: false, webSecurity: false },
    });
  } catch { return; }
  decorate(seedWin.webContents);
  seedWin.webContents.loadURL(`chrome-extension://${extId}/options.html#settings-services`).catch(() => {});
  const started = Date.now();
  const poll = setInterval(async () => {
    let state = '';
    try { state = await seedWin.webContents.executeJavaScript('window.__fdSeedState || ""'); } catch { /* 页面未就绪 */ }
    if (state === 'done' || state === 'skip' || state === 'error' || Date.now() - started > 150000) {
      clearInterval(poll);
      console.log(`[shell] seed window finished, state=${state || 'timeout'}`);
      if (seedWin && !seedWin.isDestroyed()) seedWin.destroy();
    }
  }, 1500);
}

app.whenReady().then(() => {
  tlog('app ready');
  protocol.handle('fdocr', serveOcrModel);
  attachOcrModelInterceptor();
  // 双保险：会话 UA 里任何非 ASCII 字符一律剔除（含旧 app.name 残留场景）
  try {
    const rawUa = session.defaultSession.getUserAgent();
    const asciiUa = rawUa.replace(/[\u0000-\u001f\u007f-\uffff]/g, ' ').replace(/\s{2,}/g, ' ').trim();
    if (asciiUa !== rawUa) session.defaultSession.setUserAgent(asciiUa);
  } catch { /* UA 兜底失败不阻塞启动 */ }
  const win = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    title: `${BRAND} · 文档翻译`,
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      sandbox: false,
      // Electron 不实现扩展的 host_permissions CORS 豁免：文档页直连局域网
      // 模型端点会被同源策略拦截（点击翻译无进展的根因），本地壳关闭 webSecurity
      webSecurity: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.on('closed', () => app.quit());
  // 关闭拦截：插件文档页在有未保存内容时会 preventDefault beforeunload，
  // Electron 对这种拦截是“静默取消”，表现为点 X 没反应（用户报告的“点击关闭
  // 不能关闭”）。改为壳自己弹确认框，确认后 destroy 绕过页面守卫强制退出。
  win.on('close', (event) => {
    if (forceQuit) return;
    console.log('[shell] close intercepted');
    event.preventDefault();
    if (process.env.TRANSLATEDOC_CLOSE_CONFIRM === 'off') { doForceQuit(); return; }
    dialog.showMessageBox(win, {
      type: 'question',
      buttons: ['退出', '取消'],
      defaultId: 0,
      cancelId: 1,
      title: BRAND,
      message: `退出 ${BRAND}？`,
      detail: '未完成的翻译会保留，下次打开同一文档可继续。',
      noLink: true,
    }).then(({ response }) => {
      console.log('[shell] close dialog response =', response);
      if (response === 0) doForceQuit();
    }).catch((error) => { console.log('[shell] close dialog failed:', String(error)); doForceQuit(); });
  });
  // 窗口标题固定为壳品牌（页面 <title> 仍写着插件名）
  win.on('page-title-updated', (event) => {
    event.preventDefault();
    win.setTitle(brandTitle(event.title));
  });
  // 页面内 target=_blank / 外链交给系统浏览器；扩展页 window.open（设置/翻译设置）开子窗口
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });
  win.webContents.on('did-create-window', (childWin) => {
    try { childWin.setIcon(path.join(__dirname, 'build', 'icon.png')); } catch { /* 忽略 */ }
    // 子窗口（设置页等）默认会显示原生 File/Edit/View/Window 菜单栏（用户截图红框），
    // 与主窗口保持一致：彻底隐藏。
    try { childWin.setAutoHideMenuBar(true); childWin.setMenuBarVisibility(false); childWin.removeMenu(); } catch { /* 已销毁 */ }
    decorate(childWin.webContents);
  });
  decorate(win.webContents);
  boot(win).then(() => {
    // 扩展加载完成后自动播种默认局域网服务（隐藏窗口，幂等）
    setTimeout(startSeedWindow, 1200);
  }).catch((error) => {
    dialog.showErrorBox('扩展加载失败', String(error?.message || error));
    app.quit();
  });
  // 自测钩子：win.close() 与点击标题栏 X 走同一 'close' 事件路径（绕开不可靠的无头 X 层）
  if (process.env.TRANSLATEDOC_TEST_CLOSE) {
    setTimeout(() => { console.log('[shell] test close trigger'); win.close(); }, 9000);
  }
});

app.on('window-all-closed', () => app.quit());

// 强制退出通道：destroy 绕过页面 beforeunload；扩展后台可能滞留，兜底 exit
let forceQuit = false;
app.on('before-quit', () => { forceQuit = true; });
function doForceQuit() {
  if (forceQuit) return;
  forceQuit = true;
  try {
    for (const w of BrowserWindow.getAllWindows()) w.destroy();
  } catch { /* 已销毁 */ }
  app.quit();
  setTimeout(() => { try { app.exit(0); } catch { /* 已退出 */ } }, 2000);
}
