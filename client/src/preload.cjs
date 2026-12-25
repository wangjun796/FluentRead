// preload（CommonJS）：sandbox 模式下仅支持 require，暴露最小化 IPC 桥接。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fluentClient', {
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    save: (settings) => ipcRenderer.invoke('settings:save', settings),
  },
  service: {
    test: (service) => ipcRenderer.invoke('service:test', service),
  },
  doc: {
    pickFiles: () => ipcRenderer.invoke('doc:pickFiles'),
    open: (filePath) => ipcRenderer.invoke('doc:open', filePath),
    openUrl: (url) => ipcRenderer.invoke('doc:openUrl', url),
    renderPages: (payload) => ipcRenderer.invoke('doc:renderPages', payload),
    renderCancel: (docId) => ipcRenderer.invoke('doc:renderCancel', docId),
  },
  render: {
    onPage: (callback) => {
      const listener = (_event, data) => callback(data);
      ipcRenderer.on('render:page', listener);
      return () => ipcRenderer.removeListener('render:page', listener);
    },
    onDone: (callback) => {
      const listener = (_event, data) => callback(data);
      ipcRenderer.on('render:done', listener);
      return () => ipcRenderer.removeListener('render:done', listener);
    },
    onError: (callback) => {
      const listener = (_event, data) => callback(data);
      ipcRenderer.on('render:error', listener);
      return () => ipcRenderer.removeListener('render:error', listener);
    },
  },
  translate: {
    start: (payload) => ipcRenderer.invoke('translate:start', payload),
    cancel: (jobId) => ipcRenderer.invoke('translate:cancel', jobId),
    onProgress: (callback) => {
      const listener = (_event, data) => callback(data);
      ipcRenderer.on('translate:progress', listener);
      return () => ipcRenderer.removeListener('translate:progress', listener);
    },
    onPartial: (callback) => {
      const listener = (_event, data) => callback(data);
      ipcRenderer.on('translate:partial', listener);
      return () => ipcRenderer.removeListener('translate:partial', listener);
    },
  },
  cache: {
    get: (payload) => ipcRenderer.invoke('cache:get', payload),
    save: (payload) => ipcRenderer.invoke('cache:save', payload),
  },
  recent: {
    list: () => ipcRenderer.invoke('recent:list'),
    add: (entry) => ipcRenderer.invoke('recent:add', entry),
    remove: (docId) => ipcRenderer.invoke('recent:remove', docId),
  },
  export: {
    save: (payload) => ipcRenderer.invoke('export:save', payload),
    pdf: (payload) => ipcRenderer.invoke('export:pdf', payload),
  },
  shell: {
    showItem: (target) => ipcRenderer.invoke('shell:showItem', target),
  },
});
