'use strict';
// Le seul pont entre la page et le programme : des appels nommés, et des événements.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ely', {
  platform: process.platform,
  async call(name, args) {
    const answer = await ipcRenderer.invoke('ely:call', String(name), args || {});
    if (!answer || !answer.ok) throw new Error((answer && answer.error) || 'Erreur inconnue.');
    return answer.value;
  },
  on(channel, callback) {
    const handler = (_event, name, payload) => { if (name === channel) callback(payload); };
    ipcRenderer.on('ely:event', handler);
    return () => ipcRenderer.removeListener('ely:event', handler);
  },
});
