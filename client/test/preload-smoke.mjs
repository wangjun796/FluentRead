// 独立 E2E 冒烟：验证 sandbox:true 下 preload.cjs 正确暴露 contextBridge API。
// 用 electron 运行：xvfb-run electron test/preload-smoke.mjs --no-sandbox
import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

const run = async () => {
  await app.whenReady();
  ipcMain.handle('settings:get', () => ({
    version: 1,
    basic: { theme: 'system', targetLang: 'zh-CN', mode: 'bilingual', concurrency: 3 },
    services: [],
    activeServiceId: null,
  }));
  ipcMain.handle('recent:list', () => []);
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.resolve(here, '../src/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.webContents.on('did-finish-load', async () => {
    try {
      const type = await win.webContents.executeJavaScript('typeof window.fluentClient');
      const hasSettings = await win.webContents.executeJavaScript('typeof window.fluentClient?.settings?.get');
      const hasTranslate = await win.webContents.executeJavaScript('typeof window.fluentClient?.translate?.start');
      console.log(`PRELOAD_SMOKE fluentClient=${type} settings.get=${hasSettings} translate.start=${hasTranslate}`);
      console.log(type === 'object' && hasSettings === 'function' && hasTranslate === 'function' ? 'PRELOAD_SMOKE_OK' : 'PRELOAD_SMOKE_FAIL');
    } catch (e) {
      console.log('PRELOAD_SMOKE_ERROR ' + e.message);
    }
    app.exit(0);
  });
  await win.loadFile(path.resolve(here, '../src/renderer/index.html'));
};
run().catch((e) => { console.error('E2E_FAIL', e); app.exit(1); });
