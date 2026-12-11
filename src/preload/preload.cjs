// The only bridge between FRIDAY's windows and her main process: a fixed list of channels.
const { contextBridge, ipcRenderer } = require('electron');

const INVOKE = new Set([
  'settings:get', 'settings:update', 'voices:list', 'status:get', 'auth:set-key', 'auth:clear-key', 'auth:open-login',
  'chat:send', 'chat:reset', 'meeting:start', 'meeting:stop', 'meeting:save', 'meeting:transcript',
  'journal:list', 'journal:remove', 'app:open-path', 'voice:log', 'setup:status', 'setup:choose-project', 'setup:done', 'perm:status', 'perm:open',
]);
const SEND = new Set([
  'audio:segment', 'audio:speech', 'audio:idle', 'approval:answer', 'audio:level', 'audio:error', 'orb:move', 'orb:hit', 'orb:click', 'orb:dblclick', 'orb:menu',
  'companion:listen', 'companion:stop', 'companion:mute', 'companion:help-answer', 'companion:standup', 'companion:summary',
  'companion:speak-meeting', 'panel:show', 'capture:timeout', 'voice:test',
]);
const ON = new Set([
  'state', 'capture', 'play', 'audio:stop', 'audio:duck', 'mic', 'ui', 'settings', 'status', 'meeting:line', 'meeting:state', 'system-audio', 'asr:progress', 'panel:tab', 'cursor',
]);

contextBridge.exposeInMainWorld('friday', {
  invoke: (ch, ...a) => (INVOKE.has(ch) ? ipcRenderer.invoke(ch, ...a) : Promise.reject(new Error(`blocked ${ch}`))),
  send: (ch, ...a) => SEND.has(ch) && ipcRenderer.send(ch, ...a),
  on: (ch, fn) => {
    if (!ON.has(ch)) return () => {};
    const h = (_e, ...a) => fn(...a);
    ipcRenderer.on(ch, h);
    return () => ipcRenderer.removeListener(ch, h);
  },
});
