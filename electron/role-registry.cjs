const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { spawn } = require('node:child_process');

const PETS = {
  yaya: { name: '娅娅', forms: ['red', 'blue', 'solar5', 'white'], hotkey: 'Ctrl+Alt+Y' },
  aimisi: { name: '爱弥斯', forms: ['aimisi'], hotkey: 'Ctrl+Alt+A' },
  sigrid: { name: '西格莉卡', forms: ['sigrid'], hotkey: 'Ctrl+Alt+S' },
  lily: { name: '莉莉', forms: ['lily', 'lily_nurse', 'lily_tights'], hotkey: 'Ctrl+Alt+L' },
};

function statusPipe(profile) {
  const id = crypto.createHash('sha256').update(path.resolve(profile).toLowerCase()).digest('hex').slice(0, 32);
  return '\\\\.\\pipe\\denia-pet-' + id;
}

// 单向状态通道，只返回角色和窗口状态。控制指令由 Electron 的单实例机制交给对应角色。
function announce(profile, snapshot) {
  const server = net.createServer(socket => {
    socket.on('error', () => {});
    socket.end(JSON.stringify(snapshot()));
  });
  server.on('error', error => console.warn('桌宠状态通道不可用', error.code));
  server.listen(statusPipe(profile));
  server.unref();
  return server;
}
function readStatus(profile) {
  return new Promise(resolve => {
    const socket = net.connect(statusPipe(profile));
    let data = '';
    const finish = result => { socket.destroy(); resolve(result); };
    socket.setTimeout(800, () => finish({ state: 'unknown' }));
    socket.on('error', error => finish({ state: ['ENOENT','ECONNREFUSED'].includes(error.code) ? 'off' : 'unknown' }));
    socket.on('data', chunk => { data += chunk; if (data.length > 1024) finish({ state: 'unknown' }); });
    socket.on('end', () => {
      try { finish(JSON.parse(data)); } catch { finish({ state: 'unknown' }); }
    });
  });
}
function launchInstance(app, args) {
  const switches = process.argv.filter(arg => arg.startsWith('--user-data-dir='));
  const child = spawn(process.execPath, [...(app.isPackaged ? [] : [app.getAppPath()]), ...switches, ...args],
    { cwd: app.getAppPath(), detached: true, stdio: 'ignore' });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}
module.exports = { PETS, announce, readStatus, launchInstance };
