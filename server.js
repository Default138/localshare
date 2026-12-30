const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const multer = require('multer');
const QRCode = require('qrcode');
const { WebSocketServer } = require('ws');

function getLocalIPs() {
  const nets = os.networkInterfaces();
  const ips = [];

  for (const [iface, list] of Object.entries(nets)) {
    if (!list) continue;
    const isVirtual = /virtual|vmware|vbox|vethernet|wsl|docker|loopback|tailscale|zerotier/i.test(iface);
    for (const net of list) {
      if (net.family === 'IPv4' && !net.internal) {
        let priority = 3;
        if (!isVirtual && net.address.startsWith('192.168.')) priority = 1;
        else if (!isVirtual && net.address.startsWith('10.')) priority = 2;
        else if (isVirtual) priority = 5;
        ips.push({ address: net.address, iface, priority });
      }
    }
  }

  ips.sort((a, b) => a.priority - b.priority);
  return ips.length ? ips : [{ address: '127.0.0.1', iface: 'local', priority: 9 }];
}

function sanitizeFilename(name) {
  return String(name || 'arquivo')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .trim() || 'arquivo';
}

function getUniqueFilename(dir, desiredName) {
  const safe = sanitizeFilename(desiredName);
  const ext = path.extname(safe);
  const base = path.basename(safe, ext);
  let candidate = safe;
  let counter = 1;

  while (fs.existsSync(path.join(dir, candidate))) {
    candidate = `${base} (${counter})${ext}`;
    counter++;
  }
  return candidate;
}

function isLocalRequest(req) {
  const addr = req.socket?.remoteAddress || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function loadJson(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch {
    // usa fallback se o arquivo estiver corrompido
  }
  return fallback;
}

function saveJson(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

async function startServer(options = {}) {
  const port = options.port || 53317;
  const downloadsDir = options.downloadsDir || path.join(os.homedir(), 'Downloads', 'LocalShare');
  const dataDir = options.dataDir || path.join(__dirname, '.data');

  fs.mkdirSync(downloadsDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  const configPath = path.join(dataDir, 'config.json');
  const historyPath = path.join(dataDir, 'history.json');

  const config = loadJson(configPath, {
    deviceName: os.hostname() || 'Meu PC',
    password: ''
  });

  let history = loadJson(historyPath, []);
  let sessionSalt = crypto.randomBytes(16).toString('hex');

  function currentToken() {
    if (!config.password) return '';
    return crypto.createHash('sha256').update(`${config.password}:${sessionSalt}`).digest('hex');
  }

  function isAuthorized(req, explicitToken) {
    if (!config.password) return true;
    if (isLocalRequest(req)) return true;
    const token = explicitToken || req.headers['x-access-token'] || req.query.token || '';
    return token === currentToken();
  }

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(express.static(path.join(__dirname, 'public')));

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });
  const clients = new Map();

  function broadcast(payload, onlyAuthorized = true) {
    const data = JSON.stringify(payload);
    for (const [ws, info] of clients.entries()) {
      if (ws.readyState !== 1) continue;
      if (onlyAuthorized && !info.authorized) continue;
      ws.send(data);
    }
  }

  function getDeviceList() {
    return Array.from(clients.values())
      .filter((c) => c.authorized)
      .map(({ id, name, deviceType, ip, isHost }) => ({ id, name, deviceType, ip, isHost }));
  }

  function broadcastDevices() {
    broadcast({ type: 'devices_update', devices: getDeviceList() });
  }

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const token = url.searchParams.get('token') || '';
    const local = isLocalRequest(req);
    const authorized = !config.password || local || token === currentToken();

    if (!authorized) {
      ws.close(4001, 'Unauthorized');
      return;
    }

    const rawName = url.searchParams.get('name') || (local ? config.deviceName : 'Dispositivo');
    const deviceType = url.searchParams.get('type') || (local ? 'desktop' : 'mobile');
    const ip = (req.socket.remoteAddress || '').replace('::ffff:', '');

    const clientInfo = {
      id: crypto.randomUUID(),
      name: rawName.slice(0, 40),
      deviceType,
      ip,
      isHost: local,
      authorized: true
    };

    clients.set(ws, clientInfo);
    broadcastDevices();

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'rename' && typeof msg.name === 'string' && msg.name.trim()) {
          clientInfo.name = msg.name.trim().slice(0, 40);
          broadcastDevices();
        }
      } catch {
        // ignora mensagens malformadas
      }
    });

    ws.on('close', () => {
      clients.delete(ws);
      broadcastDevices();
    });
  });

  // Middleware de autenticação para rotas protegidas
  function requireAuth(req, res, next) {
    if (isAuthorized(req)) return next();
    res.status(401).json({ error: 'Senha necessária.' });
  }

  // Status inicial e informações de rede
  app.get('/api/status', (req, res) => {
    const ips = getLocalIPs();
    const urls = ips.map((item) => ({
      iface: item.iface,
      ip: item.address,
      url: `http://${item.address}:${port}`
    }));

    res.json({
      isHost: isLocalRequest(req),
      hasPassword: Boolean(config.password),
      authorized: isAuthorized(req),
      deviceName: config.deviceName,
      downloadsDir,
      port,
      urls,
      activeUrl: urls[0].url
    });
  });

  // Login com senha
  app.post('/api/auth', (req, res) => {
    const { password = '' } = req.body || {};
    if (!config.password || password === config.password) {
      return res.json({ ok: true, token: currentToken() });
    }
    res.status(401).json({ ok: false, error: 'Senha incorreta.' });
  });

  // Gera QR Code para o IP selecionado
  app.get('/api/qr', async (req, res) => {
    try {
      const ips = getLocalIPs();
      const chosenIp = ips.find((i) => i.address === req.query.ip)?.address || ips[0].address;
      const targetUrl = `http://${chosenIp}:${port}`;
      const qrDataUrl = await QRCode.toDataURL(targetUrl, {
        width: 260,
        margin: 2,
        color: { dark: '#0b0720', light: '#ffffff' }
      });
      res.json({ url: targetUrl, qrDataUrl });
    } catch {
      res.status(500).json({ error: 'Erro ao gerar QR Code.' });
    }
  });

  // Histórico de transferências
  app.get('/api/history', requireAuth, (_req, res) => {
    res.json({ history });
  });

  app.delete('/api/history/:id', requireAuth, (req, res) => {
    history = history.filter((item) => item.id !== req.params.id);
    saveJson(historyPath, history);
    broadcast({ type: 'history_update', history });
    res.json({ ok: true });
  });

  app.delete('/api/history', requireAuth, (_req, res) => {
    history = [];
    saveJson(historyPath, history);
    broadcast({ type: 'history_update', history });
    res.json({ ok: true });
  });

  // Envio de texto rápido
  app.post('/api/text', requireAuth, (req, res) => {
    const text = String(req.body?.text || '').trim();
    const sender = String(req.body?.sender || 'Dispositivo').slice(0, 40);
    if (!text) return res.status(400).json({ error: 'Texto vazio.' });

    const entry = {
      id: crypto.randomUUID(),
      type: 'text',
      name: text.length > 50 ? `${text.slice(0, 50)}...` : text,
      text,
      size: Buffer.byteLength(text, 'utf8'),
      sender,
      timestamp: Date.now()
    };

    history.unshift(entry);
    history = history.slice(0, 200);
    saveJson(historyPath, history);
    broadcast({ type: 'history_update', history, latest: entry });
    res.json({ ok: true, entry });
  });

  // Upload com streaming em disco + progresso ao vivo via WebSocket
  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, downloadsDir),
    filename: (req, file, cb) => {
      const idx = req._fileIndex || 0;
      req._fileIndex = idx + 1;
      const customNames = req._utf8Names || [];
      const originalName = customNames[idx] || Buffer.from(file.originalname, 'latin1').toString('utf8');
      file._resolvedName = sanitizeFilename(originalName);
      cb(null, getUniqueFilename(downloadsDir, file._resolvedName));
    }
  });

  const upload = multer({ storage });

  app.post('/api/upload', requireAuth, (req, res) => {
    const transferId = String(req.headers['x-transfer-id'] || crypto.randomUUID());
    const sender = decodeURIComponent(String(req.headers['x-sender-name'] || 'Dispositivo')).slice(0, 40);
    const totalBytes = Number(req.headers['content-length']) || 0;
    const fileCount = Number(req.headers['x-file-count']) || 1;

    try {
      req._utf8Names = req.headers['x-file-names']
        ? JSON.parse(decodeURIComponent(String(req.headers['x-file-names'])))
        : [];
    } catch {
      req._utf8Names = [];
    }

    let receivedBytes = 0;
    const startedAt = Date.now();
    let lastEmit = 0;

    req.on('data', (chunk) => {
      receivedBytes += chunk.length;
      const now = Date.now();
      if (now - lastEmit >= 150) {
        lastEmit = now;
        const elapsedSec = Math.max((now - startedAt) / 1000, 0.1);
        const speedBps = receivedBytes / elapsedSec;
        const percent = totalBytes ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100)) : 0;
        broadcast({
          type: 'transfer_progress',
          transferId,
          sender,
          fileCount,
          receivedBytes,
          totalBytes,
          percent,
          speedBps
        });
      }
    });

    upload.array('files', 100)(req, res, (err) => {
      if (err) {
        broadcast({ type: 'transfer_done', transferId, ok: false });
        return res.status(500).json({ error: 'Falha ao salvar arquivos.' });
      }

      const files = req.files || [];
      const created = files.map((file) => ({
        id: crypto.randomUUID(),
        type: 'file',
        name: file._resolvedName || file.filename,
        storedName: file.filename,
        size: file.size,
        mime: file.mimetype,
        sender,
        timestamp: Date.now()
      }));

      history = [...created.reverse(), ...history].slice(0, 200);
      saveJson(historyPath, history);

      broadcast({ type: 'transfer_done', transferId, ok: true, sender, count: created.length });
      broadcast({ type: 'history_update', history, latest: created[0] });
      res.json({ ok: true, files: created });
    });
  });

  // Download de arquivo por ID
  app.get('/api/files/:id/download', requireAuth, (req, res) => {
    const item = history.find((h) => h.id === req.params.id && h.type === 'file');
    if (!item) return res.status(404).json({ error: 'Arquivo não encontrado.' });

    const filePath = path.join(downloadsDir, item.storedName);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Arquivo foi movido ou excluído da pasta Downloads/LocalShare.' });
    }
    res.download(filePath, item.name);
  });

  // Configurações (apenas host local pode alterar senha e nome do PC)
  app.post('/api/settings', (req, res) => {
    if (!isLocalRequest(req)) {
      return res.status(403).json({ error: 'Apenas o PC principal pode alterar essas configurações.' });
    }

    const { deviceName, password } = req.body || {};
    const passwordChanged = typeof password === 'string' && password !== config.password;

    if (typeof deviceName === 'string' && deviceName.trim()) {
      config.deviceName = deviceName.trim().slice(0, 40);
      for (const info of clients.values()) {
        if (info.isHost) info.name = config.deviceName;
      }
    }

    if (passwordChanged) {
      config.password = password.trim();
      sessionSalt = crypto.randomBytes(16).toString('hex');
      // desconecta dispositivos externos para exigirem a nova senha
      for (const [ws, info] of clients.entries()) {
        if (!info.isHost) ws.close(4001, 'Password updated');
      }
    }

    saveJson(configPath, config);
    broadcastDevices();
    res.json({
      ok: true,
      deviceName: config.deviceName,
      hasPassword: Boolean(config.password)
    });
  });

  await new Promise((resolve) => server.listen(port, '0.0.0.0', resolve));

  return {
    port,
    downloadsDir,
    getFilePathById: (id) => {
      const item = history.find((h) => h.id === id && h.type === 'file');
      return item ? path.join(downloadsDir, item.storedName) : null;
    },
    close: () => {
      wss.close();
      server.close();
    }
  };
}

if (require.main === module) {
  startServer().then(({ port, downloadsDir }) => {
    const ips = getLocalIPs();
    console.log(`LocalShare rodando em: http://${ips[0].address}:${port}`);
    console.log(`Pasta de downloads: ${downloadsDir}`);
  });
}

module.exports = { startServer };