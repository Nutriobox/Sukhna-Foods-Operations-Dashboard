// Only for the app's own two local pages (pairing, printer settings). The dashboard page never gets this.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('sukhna', {
  pair: (code) => ipcRenderer.invoke('pair', code),
  printers: () => ipcRenderer.invoke('printers'),
  savePrinters: (pf) => ipcRenderer.invoke('save-printers', pf),
});
