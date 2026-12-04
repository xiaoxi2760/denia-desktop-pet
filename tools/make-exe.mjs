// 打包脚本：把当前项目打成根目录干净、以总控台为主入口的「桌宠.exe」发布目录。
// 用法（项目根目录）：
//   双击 打包成exe.cmd（内部执行：ELECTRON_RUN_AS_NODE=1 electron.exe tools/make-exe.mjs）
//   加 --share 生成不含版权模型与开发机的外测包（发布/桌宠-外测版）
//
// 目录布局：
//   桌宠/
//   ├── 桌宠.exe        （~10 KB 原生入口：无黑框，双击默认打开总控台）
//   ├── model/          （外测包预建空套装目录；自用版内置全套）
//   ├── 使用说明.txt
//   └── runtime/        （Electron/Chromium 运行时、裁减后的 locales 与 resources/app）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const SRC = path.resolve(import.meta.dirname, '..');
const share = process.argv.includes('--share');
const OUT = path.join(SRC, '发布', share ? '桌宠-外测版' : '桌宠');
const RUNTIME = path.join(OUT, 'runtime');
const APP = path.join(RUNTIME, 'resources', 'app');
const MODEL_OUT = path.join(OUT, 'model');
const DIST = path.join(SRC, 'node_modules', 'electron', 'dist');

const BUILD_ONLY_TOOLS = new Set([
  'rcedit-x64.exe',
  'make-exe.mjs',
  'make-icon.mjs',
  'capture-form.mjs',
]);

const copyDir = (from, to) => fs.cpSync(from, to, { recursive: true });
const sizeMb = (p) => {
  let total = 0;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else total += fs.statSync(f).size;
    }
  };
  try { walk(p); } catch { return 0; }
  return (total / 1048576).toFixed(1);
};

// —— ico（Vista+ 支持在 ico 里直接嵌 PNG）——
function pngToIco(pngPath, icoPath) {
  const png = fs.readFileSync(pngPath);
  const w = png.readUInt32BE(16);
  const h = png.readUInt32BE(20);
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(1, 4);
  const entry = Buffer.alloc(16);
  entry.writeUInt8(w >= 256 ? 0 : w, 0); entry.writeUInt8(h >= 256 ? 0 : h, 1);
  entry.writeUInt16LE(1, 4); entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(png.length, 8); entry.writeUInt32LE(22, 12);
  fs.writeFileSync(icoPath, Buffer.concat([header, entry, png]));
}

function findCscExe() {
  const winDir = process.env.SystemRoot || 'C:\\Windows';
  const candidates = [
    path.join(winDir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(winDir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function buildNativeLauncher(outExePath, icoPath) {
  const csc = findCscExe();
  if (!csc) {
    throw new Error('找不到系统 .NET Framework C# 编译器 (csc.exe)，无法生成轻量根入口 桌宠.exe');
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-launcher-'));
  const csPath = path.join(tmpDir, 'Launcher.cs');
  const source = [
    'using System;',
    'using System.Diagnostics;',
    'using System.IO;',
    'using System.Text;',
    'using System.Windows.Forms;',
    '',
    'internal static class Program {',
    '  private static string QuoteArg(string arg) {',
    '    if (string.IsNullOrEmpty(arg)) return "\\"\\"";',
    '    bool needQuote = false;',
    '    foreach (char c in arg) { if (char.IsWhiteSpace(c) || c == \'\\"\') { needQuote = true; break; } }',
    '    if (!needQuote) return arg;',
    '    var sb = new StringBuilder();',
    '    sb.Append(\'\\"\');',
    '    int backslashes = 0;',
    '    foreach (char c in arg) {',
    '      if (c == \'\\\\\') { backslashes++; }',
    '      else if (c == \'\\"\') { sb.Append(\'\\\\\', backslashes * 2 + 1); sb.Append(\'\\"\'); backslashes = 0; }',
    '      else { if (backslashes > 0) { sb.Append(\'\\\\\', backslashes); backslashes = 0; } sb.Append(c); }',
    '    }',
    '    if (backslashes > 0) sb.Append(\'\\\\\', backslashes * 2);',
    '    sb.Append(\'\\"\');',
    '    return sb.ToString();',
    '  }',
    '',
    '  [STAThread]',
    '  private static int Main(string[] args) {',
    '    string baseDir = AppDomain.CurrentDomain.BaseDirectory;',
    '    string runtimeDir = Path.Combine(baseDir, "runtime");',
    '    string runtimeExe = Path.Combine(runtimeDir, "denia-runtime.exe");',
    '    if (!File.Exists(runtimeExe)) {',
    '      MessageBox.Show("找不到运行库：" + runtimeExe + "\\n请勿删除或移动 runtime 目录。", "桌宠启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);',
    '      return 1;',
    '    }',
    '    var joined = new StringBuilder();',
    '    for (int i = 0; i < args.Length; i++) {',
    '      if (i > 0) joined.Append(\' \');',
    '      joined.Append(QuoteArg(args[i]));',
    '    }',
    '    var psi = new ProcessStartInfo {',
    '      FileName = runtimeExe,',
    '      Arguments = joined.ToString(),',
    '      WorkingDirectory = runtimeDir,',
    '      UseShellExecute = false,',
    '    };',
    '    Process.Start(psi);',
    '    return 0;',
    '  }',
    '}',
  ].join('\r\n');

  try {
    fs.writeFileSync(csPath, source, 'utf8');
    const cscArgs = [
      '/nologo',
      '/target:winexe',
      '/platform:anycpu',
      '/optimize+',
      ...(icoPath && fs.existsSync(icoPath) ? [`/win32icon:${icoPath}`] : []),
      `/out:${outExePath}`,
      csPath,
    ];
    const r = spawnSync(csc, cscArgs, { encoding: 'utf8' });
    if (r.status !== 0) {
      throw new Error(`csc.exe 编译失败：${(r.stderr || r.stdout || '').trim()}`);
    }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* 忽略 */ }
  }
}

console.log('[1/6] 清理并创建输出目录 …');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(APP, { recursive: true });

console.log('[2/6] 复制 Electron 运行时到 runtime/ 并裁剪语言包 …');
if (!fs.existsSync(path.join(DIST, 'electron.exe'))) {
  console.error('  找不到 node_modules/electron/dist/electron.exe —— 先在项目目录 npm install');
  process.exit(1);
}
copyDir(DIST, RUNTIME);
const runtimeExe = path.join(RUNTIME, 'denia-runtime.exe');
fs.renameSync(path.join(RUNTIME, 'electron.exe'), runtimeExe);

// 仅保留中英语言包，裁掉其余 50+ 个 .pak（可省约 45 MB）
const localesDir = path.join(RUNTIME, 'locales');
if (fs.existsSync(localesDir)) {
  const keepLocales = new Set(['zh-cn.pak', 'en-us.pak']);
  for (const name of fs.readdirSync(localesDir)) {
    if (!keepLocales.has(name.toLowerCase())) {
      fs.rmSync(path.join(localesDir, name), { force: true });
    }
  }
}

console.log('[3/6] 复制应用源码到 runtime/resources/app …');
const runtimeDirs = ['electron', 'app', 'assets', 'audio', 'tools', 'motions', 'presets'];
const shouldSkipAppFile = (relPath) => {
  const norm = relPath.replace(/\\/g, '/');
  if (norm.startsWith('tools/')) {
    const base = path.posix.basename(norm);
    if (BUILD_ONLY_TOOLS.has(base)) return true;
  }
  return false;
};

if (share) {
  // 只取版本库里的资源，不能把开发机的适配器私有配置一起装包。
  const tracked = spawnSync('git', ['ls-files', '-z', '--', ...runtimeDirs], { cwd: SRC, encoding: 'utf8' });
  if (tracked.status !== 0) throw new Error('无法取得外测包文件清单');
  for (const name of tracked.stdout.split('\0').filter(Boolean)) {
    if (shouldSkipAppFile(name)) continue;
    const dest = path.join(APP, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(SRC, name), dest);
  }
  const requiredRuntime = [
    'electron/entry.cjs',
    'electron/main.cjs',
    'electron/manager.cjs',
    'electron/role-registry.cjs',
    'electron/standalone-stream.cjs',
    'electron/model-catalog.cjs',
    'app/lib/ImageAttach.js',
    'app/lib/CompanionTimer.js',
  ];
  const missingRuntime = requiredRuntime.filter((rel) => !fs.existsSync(path.join(APP, rel)));
  if (missingRuntime.length > 0) {
    throw new Error(`外测包缺少必需运行模块（--share 仅打包 git 已跟踪文件）：${missingRuntime.join(', ')}`);
  }
} else {
  for (const name of runtimeDirs) {
    const srcDir = path.join(SRC, name);
    if (!fs.existsSync(srcDir)) continue;
    fs.cpSync(srcDir, path.join(APP, name), {
      recursive: true,
      filter: (srcPath) => {
        const rel = path.relative(SRC, srcPath);
        return !shouldSkipAppFile(rel);
      },
    });
  }
}
for (const name of ['package.json', 'package-lock.json', 'config.example.json']) {
  const f = path.join(SRC, name);
  if (fs.existsSync(f)) fs.copyFileSync(f, path.join(APP, name));
}

console.log('[4/6] 准备根目录 model/ 模型目录 …');
if (share) {
  fs.mkdirSync(MODEL_OUT, { recursive: true });
  // 保留套装目录名，方便测试者对照原始下载包把 PMX 和贴图放进根目录 model/。
  for (const entry of fs.readdirSync(path.join(SRC, 'model'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const folder = path.join(SRC, 'model', entry.name);
    for (const file of fs.readdirSync(folder, { recursive: true }).filter((f) => /\.pmx$/i.test(f))) {
      fs.mkdirSync(path.join(MODEL_OUT, entry.name, path.dirname(file)), { recursive: true });
    }
  }
} else {
  copyDir(path.join(SRC, 'model'), MODEL_OUT);
}

console.log('[5/6] 生成轻量根入口 桌宠.exe 并内嵌图标 …');
const iconTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-ico-'));
let icoForExe = path.join(SRC, 'assets', 'icon.ico');
if (!fs.existsSync(icoForExe)) {
  icoForExe = path.join(iconTmpDir, 'denia.ico');
  pngToIco(path.join(SRC, 'assets', 'tray.png'), icoForExe);
}

try {
  const outExe = path.join(OUT, '桌宠.exe');
  buildNativeLauncher(outExe, icoForExe);

  const rcedit = path.join(SRC, 'tools', 'rcedit-x64.exe');
  if (fs.existsSync(rcedit)) {
    const r = spawnSync(rcedit, [runtimeExe, '--set-icon', icoForExe], { encoding: 'utf8' });
    if (r.status === 0) {
      console.log('  runtime 图标已同步内嵌。');
    } else {
      console.log('  ⚠ runtime 图标内嵌失败（根入口 桌宠.exe 不受影响）：', (r.stderr || r.stdout || '').trim().slice(0, 200));
    }
  }
} finally {
  try { fs.rmSync(iconTmpDir, { recursive: true, force: true }); } catch { /* 忽略 */ }
}

fs.writeFileSync(path.join(OUT, '使用说明.txt'), [
  'Denia · 桌宠总控台（免安装版）',
  '',
  '· 直接双击「桌宠.exe」打开【桌宠总控台 · Denia Studio】：',
  '  可在同一界面内启动 / 隐藏 / 退出娅娅、爱弥斯、西格莉卡、莉莉四位角色，',
  '  支持在线热换装、实时遥控（捏脸 / 姿态 / 番茄钟 / 喝水提醒）及管理 model/ 衣橱。',
  '· 模型目录就在本文件夹根部的 model/ ：',
  ...(share ? [
    '  外测版不包含受版权保护的模型资源。首次使用前，请将获取的 PMX 与同目录贴图',
    '  放入 model/ 对应套装文件夹内（或打开总控台「模型衣橱」查看缺失项与目录）。',
  ] : [
    '  本包已内置全部模型；各角色配置与记忆存放在 %APPDATA%/denia-desktop。',
    '  模型版权归广州库洛科技（鸣潮二次创作素材），请勿公开再配布或商用。',
  ]),
  '· 高级快捷方式参数：桌宠.exe --pet=yaya / aimisi / sigrid / lily 可跳过总控台直接拉起单个角色。',
  '· runtime/ 目录存放 Chromium 运行时与程序源码，请保持与 桌宠.exe 同目录，不要随意删除。',
  '',
].join('\r\n'));

const exeKb = (fs.statSync(path.join(OUT, '桌宠.exe')).size / 1024).toFixed(1);
console.log('[6/6] 完成。');
console.log(`  产物目录：${OUT}`);
console.log(`  根入口体积：桌宠.exe 仅 ${exeKb} KB`);
console.log(`  总大小：约 ${sizeMb(OUT)} MB（Chromium 与运行库全部收敛至 runtime/）`);
