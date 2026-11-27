const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('setup',{
  accountAvailable:()=>ipcRenderer.invoke('qx:setup-account-ready'),
  openAccount:()=>ipcRenderer.invoke('qx:setup-account'),
  save:key=>ipcRenderer.invoke('qx:setup-save',key),
  openKeys:()=>ipcRenderer.invoke('qx:setup-keys'),
  openBackup:()=>ipcRenderer.invoke('qx:setup-backup'),
});
