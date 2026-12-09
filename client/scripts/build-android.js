const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const clientDir = path.resolve(__dirname, '..');
const androidDir = path.join(clientDir, 'android');
const prodEnvPath = path.join(clientDir, '.env.production');

const parseEnvFile = (filePath) => {
  const vars = {};
  if (!fs.existsSync(filePath)) return vars;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim();
    if (key) vars[key] = val;
  }
  return vars;
};

const prodVars = parseEnvFile(prodEnvPath);
const env = {
  ...process.env,
  CI: 'true',
  REACT_APP_API_URL: prodVars.REACT_APP_API_URL || process.env.REACT_APP_API_URL,
  REACT_APP_SOCKET_URL: prodVars.REACT_APP_SOCKET_URL || process.env.REACT_APP_SOCKET_URL
};

if (!env.ANDROID_HOME && process.platform === 'win32' && process.env.LOCALAPPDATA) {
  const defaultSdk = path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk');
  if (fs.existsSync(defaultSdk)) {
    env.ANDROID_HOME = defaultSdk;
  }
}

const run = (cmd, cwd) => {
  console.log(`\n> ${cmd}`);
  execSync(cmd, { cwd, env, stdio: 'inherit' });
};

run('npx react-scripts build', clientDir);
run('npx cap sync android', clientDir);

const gradleCmd = process.platform === 'win32' ? 'gradlew.bat assembleDebug' : './gradlew assembleDebug';
run(gradleCmd, androidDir);

const apkPath = path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
console.log(`\nAPK built cleanly: ${apkPath}`);
