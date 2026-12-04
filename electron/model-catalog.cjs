const fs = require('node:fs');
const path = require('node:path');

const ROLE_THEMES = {
  yaya: {
    accent: '#e89bb8',
    accent2: '#a884ff',
    glow: 'rgba(232,155,184,0.34)',
    tagline: '星炬学院 · 四形态衣橱',
  },
  aimisi: {
    accent: '#f0be7a',
    accent2: '#ff9666',
    glow: 'rgba(240,190,122,0.34)',
    tagline: '温柔陪伴 · 全表情脸颊互动',
  },
  sigrid: {
    accent: '#7cd4b0',
    accent2: '#63b8ff',
    glow: 'rgba(124,212,176,0.34)',
    tagline: '冷静守护 · Facial 顶点符号',
  },
  lily: {
    accent: '#d89be8',
    accent2: '#9a7dff',
    glow: 'rgba(216,155,232,0.34)',
    tagline: '元气三装 · 瞬切眯眼笑',
  },
};

const FORM_CATALOG = [
  {
    key: 'red',
    roleId: 'yaya',
    label: '白娅娅（默认）',
    subtitle: '红色毛茸袖形态 1.4',
    portrait: 'red',
    cheekSupported: true,
    symbolType: 'UV 漫画符号',
    relParts: ['鸣潮_达妮娅（红色一形态-修模绑骨后', '鸣潮_达妮娅（红色毛茸袖形态）', '鸣潮_达妮娅1.4(red ver).pmx'],
  },
  {
    key: 'blue',
    roleId: 'yaya',
    label: '黑娅娅',
    subtitle: '蓝色二形态 1.2',
    portrait: 'blue',
    cheekSupported: true,
    symbolType: 'UV 漫画符号',
    relParts: ['鸣潮_达妮娅（蓝色二形态-修模绑骨后', '鸣潮_达妮娅（蓝色形态）', '鸣潮_达妮娅1.2（blue ver）.pmx'],
  },
  {
    key: 'solar5',
    roleId: 'yaya',
    label: 'Solar5娅娅',
    subtitle: 'Solar5 打歌服 1.12',
    portrait: 'solar5',
    cheekSupported: true,
    symbolType: 'UV 漫画符号',
    relParts: ['达妮娅_Solar5打歌服（领带uv修正）', '达妮娅_Solar5打歌服1.12', '达妮娅_Solar5打歌服1.12.pmx'],
  },
  {
    key: 'white',
    roleId: 'yaya',
    label: '白裙绷带娅娅',
    subtitle: '白裙绷带 1.02（碎发修复）',
    portrait: 'white',
    cheekSupported: true,
    symbolType: 'UV 漫画符号',
    relParts: ['鸣潮_达妮娅_白裙绷带(修模绑骨后）_by_鸣潮_556e8ac6dabdfeb7db46131a387ec923', '白裙绷带1.02', '鸣潮_达妮娅_白裙绷带1.02（额头前碎发修复）.pmx'],
  },
  {
    key: 'aimisi',
    roleId: 'aimisi',
    label: '爱弥斯',
    subtitle: '爱弥斯 1.05',
    portrait: 'aimisi',
    cheekSupported: true,
    symbolType: 'UV 漫画符号',
    relParts: ['鸣潮_爱弥斯(绑骨修模后)', '鸣潮_爱弥斯1.05', '鸣潮_爱弥斯1.05.pmx'],
  },
  {
    key: 'sigrid',
    roleId: 'sigrid',
    label: '西格莉卡',
    subtitle: '西格莉卡原皮',
    portrait: 'sigrid',
    cheekSupported: true,
    symbolType: 'Facial 顶点符号',
    relParts: ['西格莉卡(修模绑骨后）', '西格莉卡', '西格莉卡.pmx'],
  },
  {
    key: 'lily',
    roleId: 'lily',
    label: '莉莉',
    subtitle: '莉莉 1.05 原皮',
    portrait: 'lily',
    cheekSupported: true,
    symbolType: 'emo43 顶点符号',
    relParts: ['鸣潮_莉莉(修模绑骨后)', '鸣潮_莉莉1.05', '鸣潮_莉莉1.05.pmx'],
  },
  {
    key: 'lily_nurse',
    roleId: 'lily',
    label: '护士莉莉',
    subtitle: '护士服 1.1',
    portrait: 'lily_nurse',
    cheekSupported: true,
    symbolType: 'emo43 顶点符号',
    relParts: ['鸣潮_莉莉_护士服(修模绑骨后)', '鸣潮_莉莉_护士服1.1', '鸣潮_莉莉_护士服1.1.pmx'],
  },
  {
    key: 'lily_tights',
    roleId: 'lily',
    label: '黑丝莉莉',
    subtitle: '透明黑丝裤袜',
    portrait: 'lily_tights',
    cheekSupported: true,
    symbolType: 'emo43 顶点符号',
    relParts: ['鸣潮_莉莉_透明黑丝裤袜', '莉莉_透明黑丝裤袜', '【鸣潮】莉莉-透明黑丝裤袜_by_绿豆qwq.pmx'],
  },
];

const FORM_CATALOG_BY_KEY = Object.fromEntries(FORM_CATALOG.map((item) => [item.key, item]));

const TEXTURE_EXT_RE = /\.(png|jpe?g|tga|bmp|dds|spa|sph|webp)$/i;

function walkStats(dirPath, depth = 0) {
  const stats = { folderSizeBytes: 0, fileCount: 0, textureCount: 0, pmxFiles: [] };
  if (depth > 4) return stats;
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return stats;
  }
  for (const ent of entries) {
    const full = path.join(dirPath, ent.name);
    if (ent.isDirectory()) {
      const sub = walkStats(full, depth + 1);
      stats.folderSizeBytes += sub.folderSizeBytes;
      stats.fileCount += sub.fileCount;
      stats.textureCount += sub.textureCount;
      for (const p of sub.pmxFiles) stats.pmxFiles.push(p);
    } else if (ent.isFile()) {
      stats.fileCount += 1;
      try { stats.folderSizeBytes += fs.statSync(full).size; } catch { /* 忽略 */ }
      if (TEXTURE_EXT_RE.test(ent.name)) stats.textureCount += 1;
      if (/\.pmx$/i.test(ent.name)) stats.pmxFiles.push(ent.name);
    }
  }
  return stats;
}

/**
 * 解析 model/ 根目录：优先应用目录内 model/，打包 clean 布局下回退到根目录（runtime 上三级）。
 */
function resolveModelRoot(appRoot) {
  const localModel = path.join(appRoot, 'model');
  if (fs.existsSync(localModel)) return localModel;
  const bundleModel = path.resolve(appRoot, '..', '..', '..', 'model');
  if (path.basename(path.dirname(appRoot)) === 'resources' && fs.existsSync(bundleModel)) {
    return bundleModel;
  }
  return localModel;
}

/**
 * 扫描本地 model/ 目录，返回内置 9 套形态的磁盘与能力信息及额外模型包。
 */
function scanModelCatalog(rootDir) {
  const modelRoot = resolveModelRoot(rootDir);
  const registeredFolders = new Set();
  const forms = [];
  let installedForms = 0;
  let totalBytes = 0;

  for (const entry of FORM_CATALOG) {
    const folderName = entry.relParts[0];
    const pmxFile = entry.relParts[entry.relParts.length - 1];
    registeredFolders.add(folderName);
    const folderPath = path.join(modelRoot, folderName);
    const pmxPath = path.join(modelRoot, ...entry.relParts);
    let installed = false;
    let pmxSizeBytes = 0;
    try {
      const st = fs.statSync(pmxPath);
      if (st.isFile()) {
        installed = true;
        pmxSizeBytes = st.size;
      }
    } catch { /* 未安装模型 */ }
    const dirStats = installed ? walkStats(folderPath) : { folderSizeBytes: 0, fileCount: 0, textureCount: 0 };
    if (installed) {
      installedForms += 1;
      totalBytes += dirStats.folderSizeBytes;
    }
    forms.push({
      key: entry.key,
      roleId: entry.roleId,
      label: entry.label,
      subtitle: entry.subtitle,
      portrait: entry.portrait,
      cheekSupported: entry.cheekSupported,
      symbolType: entry.symbolType,
      folderName,
      pmxFile,
      installed,
      pmxSizeBytes,
      folderSizeBytes: dirStats.folderSizeBytes,
      fileCount: dirStats.fileCount,
      textureCount: dirStats.textureCount,
    });
  }

  const extras = [];
  try {
    const topDirs = fs.readdirSync(modelRoot, { withFileTypes: true });
    for (const ent of topDirs) {
      if (!ent.isDirectory() || registeredFolders.has(ent.name)) continue;
      const dirStats = walkStats(path.join(modelRoot, ent.name));
      if (dirStats.pmxFiles.length > 0) {
        extras.push({
          folderName: ent.name,
          pmxFiles: dirStats.pmxFiles.slice(0, 8),
          folderSizeBytes: dirStats.folderSizeBytes,
        });
      }
    }
  } catch { /* model 目录缺失时静默跳过 */ }

  return {
    forms,
    extras,
    summary: {
      totalForms: FORM_CATALOG.length,
      installedForms,
      totalBytes,
      extraCount: extras.length,
    },
  };
}

const EXACT_COMMANDS = new Set([
  'start',
  'show',
  'hide',
  'toggle-visible',
  'settings',
  'quit',
  'chat',
  'top:toggle',
  'corner',
  'voice:toggle',
  'lock:toggle',
  'free:toggle',
  'screen:look',
  'timer:toggle-pause',
  'timer:stop',
  'cheek:mute:toggle',
]);

const PATTERN_COMMANDS = [
  /^model:(red|blue|solar5|white|aimisi|sigrid|lily|lily_nurse|lily_tights)$/,
  /^cheek:(off|single|double|cup|poke)$/,
  /^feed:(cake|strawberry|soup|random)$/,
  /^timer:focus:(15|25|45)$/,
  /^timer:care:(0|30|45|60)$/,
  /^pose:(stand|sit|lie|drowsy|lean)$/,
  /^pmotion:(greeting|shy|softLaugh|clap|bow|listen|think|headshake)$/,
  /^phys:(safe|skirt|full|off|blend0\.35|blend0\.55|blend0\.8)$/,
];

/**
 * 严格白名单校验来自总管理器的控制指令，拒绝任意未注册指令或路径遍历。
 */
function validateManagerCommand(raw) {
  if (typeof raw !== 'string') return null;
  const cmd = raw.trim();
  if (!cmd || cmd.length > 64) return null;
  if (EXACT_COMMANDS.has(cmd)) return cmd;
  for (const re of PATTERN_COMMANDS) {
    if (re.test(cmd)) return cmd;
  }
  return null;
}

function isFormInstalled(rootDir, formKey) {
  const entry = FORM_CATALOG_BY_KEY[formKey];
  if (!entry) return false;
  return fs.existsSync(path.join(resolveModelRoot(rootDir), ...entry.relParts));
}

module.exports = {
  ROLE_THEMES,
  FORM_CATALOG,
  FORM_CATALOG_BY_KEY,
  resolveModelRoot,
  isFormInstalled,
  scanModelCatalog,
  validateManagerCommand,
};
