'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('danceAPI', {
  choreo: (text) => ipcRenderer.invoke('dance-choreo', text),
  play: (plan) => ipcRenderer.invoke('dance-play', plan),
  stop: () => ipcRenderer.invoke('dance-stop')
});
