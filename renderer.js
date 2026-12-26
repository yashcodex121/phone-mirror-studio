if (!window.mirrorAPI) {
  const post = (url, body = {}) =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then((r) => r.json());

  const ev = new EventSource('/api/events');
  window.mirrorAPI = {
    checkTools: (customDir) => post('/api/check-tools', { customDir }),
    listDevices: (customDir) => post('/api/list-devices', { customDir }),
    connectWifi: (ip, customDir) => post('/api/connect-wifi', { ip, customDir }),
    autoWifi: (serial, customDir) => post('/api/auto-wifi', { serial, customDir }),
    enableTcpip: (serial, customDir) => post('/api/enable-tcpip', { serial, customDir }),
    startMirror: (options) => post('/api/start-mirror', options),
    stopMirror: () => post('/api/stop-mirror'),
    startRecord: (options) => post('/api/start-record', options),
    stopRecord: () => post('/api/stop-record'),
    startCamera: (options) => post('/api/start-camera', options),
    stopCamera: () => post('/api/stop-camera'),
    takeScreenshot: (serial, outputDir, customDir) =>
      post('/api/screenshot', { serial, outputDir, customDir }),
    chooseFolder: async () => prompt('Enter folder path to save recordings:', outputDir),
    chooseToolsFolder: async () => prompt('Enter folder path containing adb.exe & scrcpy.exe:', customToolsDir),
    openFolder: (folderPath) => post('/api/open-folder', { folderPath }),
    getDefaultOutputDir: () => post('/api/default-output-dir').then((r) => r.dir),
    onMirrorLog: (cb) => ev.addEventListener('mirror-log', (e) => cb(JSON.parse(e.data))),
    onMirrorStatus: (cb) => ev.addEventListener('mirror-status', (e) => cb(JSON.parse(e.data))),
    onRecordStatus: (cb) => ev.addEventListener('record-status', (e) => cb(JSON.parse(e.data))),
    onCameraStatus: (cb) => ev.addEventListener('camera-status', (e) => cb(JSON.parse(e.data)))
  };
}

let selectedSerial = null;
let customToolsDir = localStorage.getItem('customToolsDir') || '';
let outputDir = localStorage.getItem('outputDir') || '';
let recTimerInterval = null;
let recSeconds = 0;

const adbBadge = document.getElementById('adb-badge');
const scrcpyBadge = document.getElementById('scrcpy-badge');
const deviceList = document.getElementById('device-list');
const logOutput = document.getElementById('log-output');
const outputDirText = document.getElementById('output-dir-text');
const bitrateInput = document.getElementById('bitrate');
const bitrateVal = document.getElementById('bitrate-val');
const btnStart = document.getElementById('btn-start');
const btnStop = document.getElementById('btn-stop');
const btnRecord = document.getElementById('btn-record');
let isRecording = false;
const recIndicator = document.getElementById('rec-indicator');
const recTimer = document.getElementById('rec-timer');

function appendLog(msg) {
  logOutput.textContent += `\n${msg.trimEnd()}`;
  logOutput.scrollTop = logOutput.scrollHeight;
}

function startTimer() {
  recSeconds = 0;
  recTimer.textContent = '00:00';
  recIndicator.classList.remove('hidden');
  recTimerInterval = setInterval(() => {
    recSeconds += 1;
    const mins = String(Math.floor(recSeconds / 60)).padStart(2, '0');
    const secs = String(recSeconds % 60).padStart(2, '0');
    recTimer.textContent = `${mins}:${secs}`;
  }, 1000);
}

function stopTimer() {
  if (recTimerInterval) {
    clearInterval(recTimerInterval);
    recTimerInterval = null;
  }
  recIndicator.classList.add('hidden');
}

async function checkTools() {
  const res = await window.mirrorAPI.checkTools(customToolsDir);
  adbBadge.textContent = res.adb.installed ? 'ADB: Ready' : 'ADB: Missing';
  adbBadge.className = `badge ${res.adb.installed ? 'badge-ok' : 'badge-warn'}`;

  scrcpyBadge.textContent = res.scrcpy.installed ? 'scrcpy: Ready' : 'scrcpy: Missing';
  scrcpyBadge.className = `badge ${res.scrcpy.installed ? 'badge-ok' : 'badge-warn'}`;

  if (!res.adb.installed || !res.scrcpy.installed) {
    appendLog('Tip: Install scrcpy (includes adb) or click "Set Tools Path" to point to your scrcpy folder.');
  }
}

async function refreshDevices() {
  const res = await window.mirrorAPI.listDevices(customToolsDir);
  if (!res.ok) {
    deviceList.innerHTML = `<div class="empty-state">Error: ${res.error}</div>`;
    return;
  }

  if (res.devices.length === 0) {
    selectedSerial = null;
    deviceList.innerHTML =
      '<div class="empty-state">No devices detected. Connect via USB with USB Debugging enabled.</div>';
    return;
  }

  if (!selectedSerial || !res.devices.some((d) => d.serial === selectedSerial)) {
    selectedSerial = res.devices[0].serial;
  }

  deviceList.innerHTML = '';
  res.devices.forEach((dev) => {
    const el = document.createElement('div');
    el.className = `device-item ${dev.serial === selectedSerial ? 'selected' : ''}`;
    const stateLabel =
      dev.state === 'unauthorized'
        ? '⚠️ Unauthorized — Tap Allow on phone'
        : dev.state === 'offline'
        ? '⚠️ Offline — Replug USB'
        : '✅ Ready';
    el.innerHTML = `
      <div class="device-name">${dev.model} ${dev.isWifi ? '📶' : '🔌'}</div>
      <div class="device-meta">${dev.serial} • ${stateLabel}</div>
    `;
    el.addEventListener('click', () => {
      selectedSerial = dev.serial;
      refreshDevices();
    });
    deviceList.appendChild(el);
  });
}

bitrateInput.addEventListener('input', () => {
  bitrateVal.textContent = `${bitrateInput.value} Mbps`;
});

document.getElementById('btn-refresh').addEventListener('click', refreshDevices);

document.getElementById('btn-tools-dir').addEventListener('click', async () => {
  const dir = await window.mirrorAPI.chooseToolsFolder();
  if (dir) {
    customToolsDir = dir;
    localStorage.setItem('customToolsDir', dir);
    appendLog(`Tools folder set to: ${dir}`);
    await checkTools();
    await refreshDevices();
  }
});

document.getElementById('btn-choose-dir').addEventListener('click', async () => {
  const dir = await window.mirrorAPI.chooseFolder();
  if (dir) {
    outputDir = dir;
    localStorage.setItem('outputDir', dir);
    outputDirText.textContent = dir;
  }
});

document.getElementById('btn-open-dir').addEventListener('click', () => {
  window.mirrorAPI.openFolder(outputDir);
});

document.querySelectorAll('.preset-btn').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const size = btn.dataset.size;
    const bitrate = btn.dataset.bitrate;
    const fps = btn.dataset.fps;
    document.getElementById('max-size').value = size;
    bitrateInput.value = bitrate;
    bitrateVal.textContent = `${bitrate} Mbps`;
    document.getElementById('fps').value = fps;
    appendLog(`Preset applied: ${btn.textContent.trim()} (${bitrate} Mbps, ${fps} FPS)`);

    if (!btnStop.disabled) {
      const wasCam = isCameraRunning;
      await window.mirrorAPI.stopMirror();
      setTimeout(() => {
        if (wasCam) btnCamera.click();
        else btnStart.click();
      }, 600);
    }
  });
});

document.getElementById('btn-bt-connect').addEventListener('click', async () => {
  appendLog('Bluetooth Tethering: Pair phone & PC via Bluetooth, turn ON Bluetooth Tethering on phone, then click Auto-Connect Wi-Fi (or enter Bluetooth PAN IP).');
  const ip = document.getElementById('wifi-ip').value.trim();
  if (ip) {
    const res = await window.mirrorAPI.connectWifi(ip, customToolsDir);
    appendLog(res.ok ? `Bluetooth PAN connected: ${res.stdout}` : `Connect error: ${res.stderr || res.error}`);
    await refreshDevices();
  }
});

document.getElementById('btn-auto-wifi').addEventListener('click', async () => {
  appendLog('Auto-detecting phone IP & enabling Wi-Fi...');
  const res = await window.mirrorAPI.autoWifi(selectedSerial, customToolsDir);
  appendLog(res.ok ? `Connected wirelessly (${res.ip}): ${res.stdout}` : `Auto-Wi-Fi error: ${res.error}`);
  await refreshDevices();
});

document.getElementById('btn-tcpip').addEventListener('click', async () => {
  const res = await window.mirrorAPI.enableTcpip(selectedSerial, customToolsDir);
  appendLog(res.ok ? `TCP/IP enabled: ${res.stdout}` : `TCP/IP error: ${res.stderr || res.error}`);
});

document.getElementById('btn-wifi-connect').addEventListener('click', async () => {
  const ip = document.getElementById('wifi-ip').value.trim();
  if (!ip) return appendLog('Please enter your phone IP address.');
  const res = await window.mirrorAPI.connectWifi(ip, customToolsDir);
  appendLog(res.ok ? res.stdout : `Wi-Fi connect error: ${res.stderr || res.error}`);
  await refreshDevices();
});

btnStart.addEventListener('click', async () => {
  const options = {
    serial: selectedSerial,
    customDir: customToolsDir,
    bitrate: Number(bitrateInput.value),
    fps: Number(document.getElementById('fps').value),
    maxSize: document.getElementById('max-size').value,
    audio: document.getElementById('opt-audio').checked,
    audioSource: document.getElementById('audio-source').value,
    stayAwake: document.getElementById('opt-awake').checked,
    turnScreenOff: document.getElementById('opt-screen-off').checked,
    alwaysOnTop: document.getElementById('opt-top').checked
  };

  const res = await window.mirrorAPI.startMirror(options);
  if (!res.ok) {
    appendLog(`Failed to start: ${res.error}`);
  }
});

btnStop.addEventListener('click', async () => {
  await window.mirrorAPI.stopMirror();
});

btnRecord.addEventListener('click', async () => {
  if (isRecording) {
    await window.mirrorAPI.stopRecord();
    return;
  }
  const options = {
    serial: selectedSerial,
    customDir: customToolsDir,
    outputDir,
    bitrate: Number(bitrateInput.value),
    fps: Number(document.getElementById('fps').value),
    maxSize: document.getElementById('max-size').value,
    audio: document.getElementById('opt-audio').checked
  };
  const res = await window.mirrorAPI.startRecord(options);
  if (!res.ok) {
    appendLog(`Failed to start recording: ${res.error}`);
  } else if (res.recordingFile) {
    appendLog(`Recording to: ${res.recordingFile}`);
  }
});

const btnCamera = document.getElementById('btn-camera');
let isCameraRunning = false;

btnCamera.addEventListener('click', async () => {
  if (isCameraRunning) {
    await window.mirrorAPI.stopCamera();
    return;
  }
  const facing = document.getElementById('camera-facing').value;
  const orientation = document.getElementById('camera-orientation').value;
  const res = await window.mirrorAPI.startCamera({
    serial: selectedSerial,
    customDir: customToolsDir,
    facing,
    orientation,
    bitrate: Number(bitrateInput.value),
    fps: Number(document.getElementById('fps').value),
    maxSize: document.getElementById('max-size').value
  });
  if (!res.ok) {
    appendLog(`Camera error: ${res.error}`);
  } else {
    isCameraRunning = true;
    btnCamera.textContent = '⏹ Camera Off';
    btnCamera.className = 'btn btn-danger btn-lg';
    appendLog(`Phone ${facing} camera opened!`);
  }
});

document.getElementById('btn-screenshot').addEventListener('click', async () => {
  const res = await window.mirrorAPI.takeScreenshot(selectedSerial, outputDir, customToolsDir);
  appendLog(res.ok ? `Screenshot saved: ${res.filePath}` : `Screenshot failed: ${res.error}`);
});

document.getElementById('btn-clear-log').addEventListener('click', () => {
  logOutput.textContent = 'Ready.';
});

window.mirrorAPI.onMirrorLog((data) => appendLog(data));
window.mirrorAPI.onMirrorStatus((status) => {
  btnStart.disabled = status.running;
  btnStop.disabled = !status.running;
});

window.mirrorAPI.onCameraStatus((status) => {
  isCameraRunning = status.running;
  btnCamera.textContent = status.running ? '⏹ Camera Off' : '🎥 Camera On';
  btnCamera.className = `btn ${status.running ? 'btn-danger' : 'btn-secondary'} btn-lg`;
});

window.mirrorAPI.onRecordStatus((status) => {
  isRecording = status.running;
  btnRecord.textContent = status.running ? '⏹ Stop Recording' : '⏺ Start Recording';
  btnRecord.className = `btn ${status.running ? 'btn-danger' : 'btn-secondary'} btn-lg`;
  if (status.running) {
    startTimer();
  } else {
    stopTimer();
    if (status.recordingFile) {
      appendLog(`Recording saved: ${status.recordingFile}`);
    }
  }
});

(async function init() {
  if (!outputDir) {
    outputDir = await window.mirrorAPI.getDefaultOutputDir();
  }
  outputDirText.textContent = outputDir;
  await checkTools();
  await refreshDevices();
  setInterval(refreshDevices, 3000);
})();
