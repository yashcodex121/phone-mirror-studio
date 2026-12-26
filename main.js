const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, execFile } = require('child_process');

let mainWindow = null;
let scrcpyProcess = null;

function getDefaultOutputDir() {
  const dir = path.join(os.homedir(), 'Videos', 'PhoneMirrorStudio');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function resolveBinary(name, customDir) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  if (customDir && fs.existsSync(path.join(customDir, exe))) {
    return path.join(customDir, exe);
  }
  return name;
}

function execAsync(bin, args) {
  return new Promise((resolve) => {
    execFile(bin, args, { windowsHide: true }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        stdout: (stdout || '').trim(),
        stderr: (stderr || '').trim(),
        error: error ? error.message : null
      });
    });
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 920,
    minHeight: 640,
    backgroundColor: '#0b0f19',
    title: 'Phone Mirror Studio',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile('index.html');
}

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (scrcpyProcess) {
    scrcpyProcess.kill();
    scrcpyProcess = null;
  }
  if (process.platform !== 'darwin') app.quit();
});

ipcMain.handle('get-default-output-dir', () => getDefaultOutputDir());

ipcMain.handle('check-tools', async (_event, customDir) => {
  const adbBin = resolveBinary('adb', customDir);
  const scrcpyBin = resolveBinary('scrcpy', customDir);

  const [adbRes, scrcpyRes] = await Promise.all([
    execAsync(adbBin, ['version']),
    execAsync(scrcpyBin, ['--version'])
  ]);

  return {
    adb: { installed: adbRes.ok, info: adbRes.stdout.split('\n')[0] || adbRes.error },
    scrcpy: { installed: scrcpyRes.ok, info: scrcpyRes.stdout.split('\n')[0] || scrcpyRes.error }
  };
});

ipcMain.handle('list-devices', async (_event, customDir) => {
  const adbBin = resolveBinary('adb', customDir);
  const res = await execAsync(adbBin, ['devices', '-l']);
  if (!res.ok) return { ok: false, devices: [], error: res.stderr || res.error };

  const lines = res.stdout.split(/\r?\n/).slice(1);
  const devices = lines
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('*'))
    .map((line) => {
      const parts = line.split(/\s+/);
      const serial = parts[0];
      const state = parts[1] || 'unknown';
      const modelMatch = line.match(/model:([^\s]+)/);
      const model = modelMatch ? modelMatch[1].replace(/_/g, ' ') : 'Android Device';
      const isWifi = serial.includes(':');
      return { serial, state, model, isWifi };
    });

  return { ok: true, devices };
});

ipcMain.handle('enable-tcpip', async (_event, serial, customDir) => {
  const adbBin = resolveBinary('adb', customDir);
  const args = serial ? ['-s', serial, 'tcpip', '5555'] : ['tcpip', '5555'];
  return execAsync(adbBin, args);
});

ipcMain.handle('connect-wifi', async (_event, ip, customDir) => {
  const adbBin = resolveBinary('adb', customDir);
  const target = ip.includes(':') ? ip : `${ip}:5555`;
  return execAsync(adbBin, ['connect', target]);
});

ipcMain.handle('disconnect-wifi', async (_event, ip, customDir) => {
  const adbBin = resolveBinary('adb', customDir);
  const target = ip.includes(':') ? ip : `${ip}:5555`;
  return execAsync(adbBin, ['disconnect', target]);
});

ipcMain.handle('start-mirror', async (_event, options) => {
  if (scrcpyProcess) {
    return { ok: false, error: 'Mirroring is already running.' };
  }

  const scrcpyBin = resolveBinary('scrcpy', options.customDir);
  const args = [];

  if (options.serial) {
    args.push('-s', options.serial);
  }
  if (options.bitrate) {
    args.push('--video-bit-rate', `${options.bitrate}M`);
  }
  if (options.fps) {
    args.push('--max-fps', String(options.fps));
  }
  if (options.maxSize && options.maxSize !== '0') {
    args.push('--max-size', String(options.maxSize));
  }
  if (!options.audio) {
    args.push('--no-audio');
  }
  if (options.stayAwake) {
    args.push('--stay-awake');
  }
  if (options.turnScreenOff) {
    args.push('--turn-screen-off');
  }
  if (options.alwaysOnTop) {
    args.push('--always-on-top');
  }

  let recordingFile = null;
  if (options.record) {
    const outDir = options.outputDir || getDefaultOutputDir();
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    recordingFile = path.join(outDir, `mirror-${stamp}.mp4`);
    args.push('--record', recordingFile);
  }

  try {
    scrcpyProcess = spawn(scrcpyBin, args, { windowsHide: false });
    mainWindow?.webContents.send('mirror-status', { running: true, recordingFile });

    scrcpyProcess.stdout.on('data', (chunk) => {
      mainWindow?.webContents.send('mirror-log', chunk.toString());
    });

    scrcpyProcess.stderr.on('data', (chunk) => {
      mainWindow?.webContents.send('mirror-log', chunk.toString());
    });

    scrcpyProcess.on('close', (code) => {
      scrcpyProcess = null;
      mainWindow?.webContents.send('mirror-status', {
        running: false,
        code,
        recordingFile
      });
    });

    scrcpyProcess.on('error', (err) => {
      scrcpyProcess = null;
      mainWindow?.webContents.send('mirror-log', `Error: ${err.message}\n`);
      mainWindow?.webContents.send('mirror-status', { running: false, error: err.message });
    });

    return { ok: true, recordingFile };
  } catch (err) {
    scrcpyProcess = null;
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('stop-mirror', async () => {
  if (!scrcpyProcess) return { ok: true };
  try {
    scrcpyProcess.kill('SIGINT');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('take-screenshot', async (_event, serial, outputDir, customDir) => {
  const adbBin = resolveBinary('adb', customDir);
  const outDir = outputDir || getDefaultOutputDir();
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const filePath = path.join(outDir, `screenshot-${stamp}.png`);

  return new Promise((resolve) => {
    const args = serial ? ['-s', serial, 'exec-out', 'screencap', '-p'] : ['exec-out', 'screencap', '-p'];
    const proc = spawn(adbBin, args, { windowsHide: true });
    const chunks = [];
    let errText = '';

    proc.stdout.on('data', (c) => chunks.push(c));
    proc.stderr.on('data', (c) => (errText += c.toString()));
    proc.on('close', (code) => {
      if (code === 0 && chunks.length > 0) {
        fs.writeFileSync(filePath, Buffer.concat(chunks));
        resolve({ ok: true, filePath });
      } else {
        resolve({ ok: false, error: errText || 'Failed to capture screenshot' });
      }
    });
  });
});

ipcMain.handle('choose-folder', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory']
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('choose-tools-folder', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Select folder containing scrcpy.exe and adb.exe',
    properties: ['openDirectory']
  });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('open-folder', async (_event, folderPath) => {
  const target = folderPath || getDefaultOutputDir();
  await shell.openPath(target);
  return true;
});
