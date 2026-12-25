// FluentRead 桌面壳：把插件本体（wxt 构建产物 chrome-mv3）加载进 Electron，
// 直接打开扩展的文档翻译独立页 document.html，PDF 翻译行为与浏览器插件完全一致。
const { app, BrowserWindow, shell, session, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { BRAND, THEME_CSS, BRAND_JS } = require('./brand.cjs');

// 对任意文档/设置窗口注入品牌定制与 tabs 兜底
function decorate(contents) {
  const run = () => {
    contents.insertCSS(THEME_CSS).catch(() => {});
    contents.executeJavaScript(BRAND_JS).catch(() => {});
  };
  contents.on('dom-content-loaded', run);
  contents.on('did-finish-load', run);
  contents.on('did-navigate-in-page', () => contents.executeJavaScript(BRAND_JS).catch(() => {}));
  contents.on('page-title-updated', (event) => {
    event.preventDefault();
    const browserWindow = contents.getWindow ? contents.getWindow() : null;
    if (browserWindow) browserWindow.setTitle(`${BRAND} · 文档翻译`);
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
  const win = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    title: `${BRAND} · 文档翻译`,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      sandbox: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.on('closed', () => app.quit());
  // 窗口标题固定为壳品牌（页面 <title> 仍写着插件名）
  win.on('page-title-updated', (event) => {
    event.preventDefault();
    win.setTitle(`${BRAND} · 文档翻译`);
  });
  // 页面内 target=_blank / 外链交给系统浏览器；扩展页 window.open（设置/翻译设置）开子窗口
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });
  win.webContents.on('did-create-window', (childWin) => decorate(childWin.webContents));
  decorate(win.webContents);
  boot(win).catch((error) => {
    dialog.showErrorBox('扩展加载失败', String(error?.message || error));
    app.quit();
  });
});

app.on('window-all-closed', () => app.quit());
