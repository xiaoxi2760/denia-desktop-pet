const args = process.argv.slice(1);
const forceManager = args.includes('--pet-manager');
const isPetProcess = !forceManager && (
  args.some((a) => a.startsWith('--pet=') || a.startsWith('--manager-action='))
  || process.env.PET_STANDALONE_SELFTEST === '1'
);

if (isPetProcess) require('./main.cjs');
else require('./manager.cjs');
