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

function pipeHash(profile) {
  return crypto.createHash('sha256').update(path.resolve(profile).toLowerCase()).digest('hex').slice(0, 32);
}

function statusPipe(profile) {
  return '\\\\.\\pipe\\denia-pet-' + pipeHash(profile);
}

function controlPipe(profile) {
  return '\\\\.\\pipe\\denia-pet-ctl-' + pipeHash(profile);
}

// 双向通道：statusPipe 提供只读快照；若传入 onCommand 则开放本机受控管道供总管理器即时遥控。
function announce(profile, snapshot, onCommand = null) {
  const statusServer = net.createServer(socket => {
    socket.on('error', () => {});
    try { socket.end(JSON.stringify(snapshot())); } catch { socket.destroy(); }
  });
  statusServer.on('error', error => console.warn('桌宠状态通道不可用', error.code));
  statusServer.listen(statusPipe(profile));
  statusServer.unref();

  let controlServer = null;
  if (typeof onCommand === 'function') {
    controlServer = net.createServer(socket => {
      let buf = '';
      let handled = false;
      socket.on('error', () => {});
      socket.setTimeout(1500, () => { if (!handled) socket.destroy(); });
      const processLine = async () => {
        if (handled) return;
        handled = true;
        try {
          const parsed = JSON.parse(buf.trim());
          const res = await onCommand(parsed?.cmd);
          socket.end(JSON.stringify({ ok: Boolean(res?.ok), error: res?.error || '', status: snapshot() }));
        } catch (err) {
          socket.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
        }
      };
      socket.on('data', chunk => {
        buf += chunk;
        if (buf.length > 2048) {
          handled = true;
          socket.destroy();
          return;
        }
        const nl = buf.indexOf('\n');
        if (nl !== -1) {
          buf = buf.slice(0, nl);
          processLine();
        }
      });
      socket.on('end', () => { if (buf.trim() && !handled) processLine(); });
    });
    controlServer.on('error', error => console.warn('桌宠控制通道不可用', error.code));
    controlServer.listen(controlPipe(profile));
    controlServer.unref();
  }

  return {
    close() {
      try { statusServer.close(); } catch { /* 忽略 */ }
      try { controlServer?.close(); } catch { /* 忽略 */ }
    },
  };
}
function readStatus(profile) {
  return new Promise(resolve => {
    const socket = net.connect(statusPipe(profile));
    let data = '';
    const finish = result => { socket.destroy(); resolve(result); };
    socket.setTimeout(800, () => finish({ state: 'unknown' }));
    socket.on('error', error => finish({ state: ['ENOENT','ECONNREFUSED'].includes(error.code) ? 'off' : 'unknown' }));
    socket.on('data', chunk => { data += chunk; if (data.length > 4096) finish({ state: 'unknown' }); });
    socket.on('end', () => {
      try { finish(JSON.parse(data)); } catch { finish({ state: 'unknown' }); }
    });
  });
}
function sendCommand(profile, cmd, timeoutMs = 1800) {
  return new Promise(resolve => {
    const socket = net.connect(controlPipe(profile));
    let data = '';
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs, () => finish({ ok: false, error: '控制响应超时' }));
    socket.on('error', error => {
      if (['ENOENT', 'ECONNREFUSED'].includes(error.code)) {
        finish({ ok: false, offline: true });
      } else {
        finish({ ok: false, error: String(error.message || error.code || '管道错误') });
      }
    });
    socket.on('connect', () => {
      socket.write(JSON.stringify({ cmd }) + '\n');
    });
    socket.on('data', chunk => {
      data += chunk;
      if (data.length > 4096) finish({ ok: false, error: '响应超长' });
    });
    socket.on('end', () => {
      try { finish(JSON.parse(data)); } catch { finish({ ok: false, error: '控制响应解析失败' }); }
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
module.exports = { PETS, announce, readStatus, sendCommand, launchInstance };
