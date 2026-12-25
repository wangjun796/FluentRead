// FluentRead 桌面壳：把插件本体（wxt 构建产物 chrome-mv3）加载进 Electron，
// 直接打开扩展的文档翻译独立页 document.html，PDF 翻译行为与浏览器插件完全一致。
const { app, BrowserWindow, shell, session, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { BRAND, OLD_NAMES, THEME_CSS, BRAND_JS } = require('./brand.cjs');

// 应用名必须纯 ASCII：Electron 会把 app.name（打包态取 package.json 的
// productName "TranslateDoc 文档翻译"）拼进 navigator.userAgent，而插件构造
// OpenAI 请求头时把 UA 写入 user-agent 头，HTTP Header 仅允许 ISO-8859-1，
// 中文字符导致 `Failed to construct 'Headers'`，翻译请求根本发不出去。
app.name = BRAND;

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
  // 允许扩展访问本地文件（file:// 打开 PDF 场景）
  const ext = await session.defaultSession.loadExtension(dir, { allowFileAccess: true });
  win.loadURL(`chrome-extension://${ext.id}/document.html`);
}

app.whenReady().then(() => {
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
    decorate(childWin.webContents);
  });
  decorate(win.webContents);
  boot(win).catch((error) => {
    dialog.showErrorBox('扩展加载失败', String(error?.message || error));
    app.quit();
  });
});

app.on('window-all-closed', () => app.quit());
