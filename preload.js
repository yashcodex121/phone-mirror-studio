const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mirrorAPI', {
  checkTools: (customDir) => ipcRenderer.invoke('check-tools', customDir),
  listDevices: (customDir) => ipcRenderer.invoke('list-devices', customDir),
  connectWifi: (ip, customDir) => ipcRenderer.invoke('connect-wifi', ip, customDir),
  enableTcpip: (serial, customDir) => ipcRenderer.invoke('enable-tcpip', serial, customDir),
  disconnectWifi: (ip, customDir) => ipcRenderer.invoke('disconnect-wifi', ip, customDir),
  startMirror: (options) => ipcRenderer.invoke('start-mirror', options),
  stopMirror: () => ipcRenderer.invoke('stop-mirror'),
  takeScreenshot: (serial, outputDir, customDir) =>
    ipcRenderer.invoke('take-screenshot', serial, outputDir, customDir),
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  openFolder: (folderPath) => ipcRenderer.invoke('open-folder', folderPath),
  chooseToolsFolder: () => ipcRenderer.invoke('choose-tools-folder'),
  getDefaultOutputDir: () => ipcRenderer.invoke('get-default-output-dir'),
  onMirrorLog: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('mirror-log', listener);
    return () => ipcRenderer.removeListener('mirror-log', listener);
  },
  onMirrorStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('mirror-status', listener);
    return () => ipcRenderer.removeListener('mirror-status', listener);
  }
});
