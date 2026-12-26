const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFile } = require('child_process');

const PORT = 3456;
let scrcpyProcess = null;
let recordProcess = null;
let cameraProcess = null;
const sseClients = new Set();

function getDefaultOutputDir() {
  const dir = path.join(os.homedir(), 'Videos', 'PhoneMirrorStudio');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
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

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    res.write(payload);
  }
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
  });
}

function sendJson(res, obj, code = 200) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8'
};

const server = http.createServer(async (req, res) => {
  const urlPath = req.url.split('?')[0];

  if (urlPath === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive'
    });
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  if (urlPath.startsWith('/api/')) {
    const body = await readBody(req);

    if (urlPath === '/api/default-output-dir') {
      return sendJson(res, { dir: getDefaultOutputDir() });
    }

    if (urlPath === '/api/check-tools') {
      const [adbRes, scrcpyRes] = await Promise.all([
        execAsync(resolveBinary('adb', body.customDir), ['version']),
        execAsync(resolveBinary('scrcpy', body.customDir), ['--version'])
      ]);
      return sendJson(res, {
        adb: { installed: adbRes.ok, info: adbRes.stdout.split('\n')[0] || adbRes.error },
        scrcpy: { installed: scrcpyRes.ok, info: scrcpyRes.stdout.split('\n')[0] || scrcpyRes.error }
      });
    }

    if (urlPath === '/api/list-devices') {
      const adbBin = resolveBinary('adb', body.customDir);
      const r = await execAsync(adbBin, ['devices', '-l']);
      if (!r.ok) return sendJson(res, { ok: false, devices: [], error: r.stderr || r.error });

      const devices = r.stdout
        .split(/\r?\n/)
        .slice(1)
        .map((l) => l.trim())
        .filter((l) => l.length > 0 && !l.startsWith('*'))
        .map((line) => {
          const parts = line.split(/\s+/);
          const serial = parts[0];
          const state = parts[1] || 'unknown';
          const m = line.match(/model:([^\s]+)/);
          const model = m ? m[1].replace(/_/g, ' ') : 'Android Device';
          return { serial, state, model, isWifi: serial.includes(':') };
        });
      return sendJson(res, { ok: true, devices });
    }

    if (urlPath === '/api/enable-tcpip') {
      const adbBin = resolveBinary('adb', body.customDir);
      const args = body.serial ? ['-s', body.serial, 'tcpip', '5555'] : ['tcpip', '5555'];
      return sendJson(res, await execAsync(adbBin, args));
    }

    if (urlPath === '/api/connect-wifi') {
      const adbBin = resolveBinary('adb', body.customDir);
      const target = body.ip.includes(':') ? body.ip : `${body.ip}:5555`;
      return sendJson(res, await execAsync(adbBin, ['connect', target]));
    }

    if (urlPath === '/api/auto-wifi') {
      const adbBin = resolveBinary('adb', body.customDir);
      const sArgs = body.serial ? ['-s', body.serial] : [];
      const tcpRes = await execAsync(adbBin, [...sArgs, 'tcpip', '5555']);
      if (!tcpRes.ok) return sendJson(res, { ok: false, error: tcpRes.stderr || tcpRes.error });

      const ipRes = await execAsync(adbBin, [...sArgs, 'shell', 'ip', 'route']);
      const match = ipRes.stdout.match(/src\s+(\d+\.\d+\.\d+\.\d+)/);
      if (!match) {
        return sendJson(res, { ok: false, error: 'Could not auto-detect phone IP. Make sure Wi-Fi is ON.' });
      }
      const ip = match[1];
      const connRes = await execAsync(adbBin, ['connect', `${ip}:5555`]);
      return sendJson(res, { ok: connRes.ok, ip, stdout: connRes.stdout, error: connRes.stderr || connRes.error });
    }

    if (urlPath === '/api/start-mirror') {
      if (scrcpyProcess) return sendJson(res, { ok: false, error: 'Mirroring is already running.' });
      const scrcpyBin = resolveBinary('scrcpy', body.customDir);
      const args = [];
      if (body.serial) args.push('-s', body.serial);
      if (body.bitrate) args.push('--video-bit-rate', `${body.bitrate}M`);
      if (body.fps) args.push('--max-fps', String(body.fps));
      if (body.maxSize && body.maxSize !== '0') args.push('--max-size', String(body.maxSize));
      if (!body.audio) {
        args.push('--no-audio');
      } else if (body.audioSource && body.audioSource !== 'output') {
        args.push(`--audio-source=${body.audioSource}`);
      }
      if (body.stayAwake) args.push('--stay-awake');
      if (body.turnScreenOff) args.push('--turn-screen-off');
      if (body.alwaysOnTop) args.push('--always-on-top');
      args.push('--video-buffer=0');
      if (process.platform === 'win32') args.push('--render-driver=direct3d');

      try {
        scrcpyProcess = spawn(scrcpyBin, args, { windowsHide: false });
        broadcast('mirror-status', { running: true });
        scrcpyProcess.stdout.on('data', (c) => broadcast('mirror-log', c.toString()));
        scrcpyProcess.stderr.on('data', (c) => broadcast('mirror-log', c.toString()));
        scrcpyProcess.on('close', (code) => {
          scrcpyProcess = null;
          broadcast('mirror-status', { running: false, code });
        });
        scrcpyProcess.on('error', (err) => {
          scrcpyProcess = null;
          broadcast('mirror-log', `Error: ${err.message}\n`);
          broadcast('mirror-status', { running: false, error: err.message });
        });
        return sendJson(res, { ok: true });
      } catch (err) {
        scrcpyProcess = null;
        return sendJson(res, { ok: false, error: err.message });
      }
    }

    if (urlPath === '/api/stop-mirror') {
      if (scrcpyProcess) scrcpyProcess.kill('SIGINT');
      return sendJson(res, { ok: true });
    }

    if (urlPath === '/api/start-record') {
      if (recordProcess) return sendJson(res, { ok: false, error: 'Recording is already running.' });
      const scrcpyBin = resolveBinary('scrcpy', body.customDir);
      const outDir = body.outputDir || getDefaultOutputDir();
      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const recordingFile = path.join(outDir, `record-${stamp}.mkv`);

      const args = ['--no-window', '--record', recordingFile];
      if (body.serial) args.push('-s', body.serial);
      if (body.bitrate) args.push('--video-bit-rate', `${body.bitrate}M`);
      if (body.fps) args.push('--max-fps', String(body.fps));
      if (body.maxSize && body.maxSize !== '0') args.push('--max-size', String(body.maxSize));
      if (!body.audio) {
        args.push('--no-audio');
      } else if (body.audioSource && body.audioSource !== 'output') {
        args.push(`--audio-source=${body.audioSource}`);
      }

      try {
        recordProcess = spawn(scrcpyBin, args, { windowsHide: true });
        broadcast('record-status', { running: true, recordingFile });
        recordProcess.stdout.on('data', (c) => broadcast('mirror-log', c.toString()));
        recordProcess.stderr.on('data', (c) => broadcast('mirror-log', c.toString()));
        recordProcess.on('close', (code) => {
          recordProcess = null;
          broadcast('record-status', { running: false, code, recordingFile });
        });
        recordProcess.on('error', (err) => {
          recordProcess = null;
          broadcast('mirror-log', `Record Error: ${err.message}\n`);
          broadcast('record-status', { running: false, error: err.message });
        });
        return sendJson(res, { ok: true, recordingFile });
      } catch (err) {
        recordProcess = null;
        return sendJson(res, { ok: false, error: err.message });
      }
    }

    if (urlPath === '/api/stop-record') {
      if (recordProcess) recordProcess.kill('SIGINT');
      return sendJson(res, { ok: true });
    }

    if (urlPath === '/api/start-camera') {
      if (cameraProcess) return sendJson(res, { ok: false, error: 'Camera is already running.' });
      const scrcpyBin = resolveBinary('scrcpy', body.customDir);
      const args = ['--video-source=camera', `--camera-facing=${body.facing || 'back'}`, '--no-audio'];
      if (body.bitrate) args.push('--video-bit-rate', `${body.bitrate}M`);
      if (body.fps) args.push('--max-fps', String(body.fps));
      if (body.maxSize && body.maxSize !== '0') args.push('--max-size', String(body.maxSize));
      if (body.orientation && body.orientation !== 'auto') {
        args.push(`--orientation=${body.orientation}`);
      }
      if (body.serial) args.push('-s', body.serial);
      if (process.platform === 'win32') args.push('--render-driver=direct3d');

      try {
        cameraProcess = spawn(scrcpyBin, args, { windowsHide: false });
        broadcast('camera-status', { running: true });
        cameraProcess.stdout.on('data', (c) => broadcast('mirror-log', c.toString()));
        cameraProcess.stderr.on('data', (c) => broadcast('mirror-log', c.toString()));
        cameraProcess.on('close', (code) => {
          cameraProcess = null;
          broadcast('camera-status', { running: false, code });
        });
        return sendJson(res, { ok: true });
      } catch (err) {
        cameraProcess = null;
        return sendJson(res, { ok: false, error: err.message });
      }
    }

    if (urlPath === '/api/stop-camera') {
      if (cameraProcess) cameraProcess.kill('SIGINT');
      return sendJson(res, { ok: true });
    }

    if (urlPath === '/api/screenshot') {
      const adbBin = resolveBinary('adb', body.customDir);
      const outDir = body.outputDir || getDefaultOutputDir();
      if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const filePath = path.join(outDir, `screenshot-${stamp}.png`);
      const args = body.serial ? ['-s', body.serial, 'exec-out', 'screencap', '-p'] : ['exec-out', 'screencap', '-p'];
      const proc = spawn(adbBin, args, { windowsHide: true });
      const chunks = [];
      let errText = '';
      proc.stdout.on('data', (c) => chunks.push(c));
      proc.stderr.on('data', (c) => (errText += c.toString()));
      proc.on('close', (code) => {
        if (code === 0 && chunks.length > 0) {
          fs.writeFileSync(filePath, Buffer.concat(chunks));
          sendJson(res, { ok: true, filePath });
        } else {
          sendJson(res, { ok: false, error: errText || 'Failed to capture screenshot' });
        }
      });
      return;
    }

    if (urlPath === '/api/open-folder') {
      const target = body.folderPath || getDefaultOutputDir();
      spawn('explorer', [target], { detached: true, stdio: 'ignore' }).unref();
      return sendJson(res, { ok: true });
    }

    return sendJson(res, { error: 'Not found' }, 404);
  }

  const filePath = path.join(__dirname, urlPath === '/' ? 'index.html' : urlPath);
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  } else {
    res.writeHead(404);
    res.end('Not found');
  }
});

server.listen(PORT, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${PORT}`;
  console.log(`Phone Mirror Studio running at ${url}`);
  const edge = spawn('msedge', [`--app=${url}`], { detached: true, stdio: 'ignore' });
  edge.on('error', () => {
    spawn('cmd', ['/c', 'start', url], { detached: true, stdio: 'ignore' }).unref();
  });
  edge.unref();
});
