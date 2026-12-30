const express = require('express');
const http = require('http');
const dgram = require('dgram');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const zlib = require('zlib');
const multer = require('multer');
const QRCode = require('qrcode');
const { WebSocketServer } = require('ws');

const pkg = require('./package.json');
const APP_VERSION = pkg.version || '0.2.0-beta';
const GITHUB_REPO = 'Default138/localshare';
const DISCOVERY_PORT = 53318;

function calcBroadcast(ip, netmask) {
  if (!ip || !netmask) return '255.255.255.255';
  const ipParts = ip.split('.').map(Number);
  const maskParts = netmask.split('.').map(Number);
  if (ipParts.length !== 4 || maskParts.length !== 4) return '255.255.255.255';
  return ipParts.map((octet, i) => (octet | (~maskParts[i] & 255))).join('.');
}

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
        ips.push({
          address: net.address,
          broadcast: calcBroadcast(net.address, net.netmask),
          iface,
          priority
        });
      }
    }
  }

  ips.sort((a, b) => a.priority - b.priority);
  return ips.length
    ? ips
    : [{ address: '127.0.0.1', broadcast: '255.255.255.255', iface: 'local', priority: 9 }];
}

function sanitizeSegment(seg) {
  return String(seg || 'item')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/^\.+$/, '_')
    .trim() || 'item';
}

function sanitizeRelativePath(relPath) {
  const parts = String(relPath || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((p) => p && p !== '.' && p !== '..');
  if (!parts.length) return 'arquivo';
  return parts.map(sanitizeSegment).join('/');
}

function getUniqueFilePath(baseDir, relativeName) {
  const cleanRel = sanitizeRelativePath(relativeName);
  const fullInitial = path.join(baseDir, ...cleanRel.split('/'));
  const dir = path.dirname(fullInitial);
  const ext = path.extname(fullInitial);
  const base = path.basename(fullInitial, ext);

  let candidate = fullInitial;
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base} (${counter})${ext}`);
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

function parseSemver(v) {
  const clean = String(v || '').trim().replace(/^v/i, '');
  const [core, pre = ''] = clean.split('-', 2);
  const parts = core.split('.').map((n) => parseInt(n, 10) || 0);
  return {
    major: parts[0] || 0,
    minor: parts[1] || 0,
    patch: parts[2] || 0,
    pre
  };
}

function isNewerVersion(current, candidate) {
  const cur = parseSemver(current);
  const cand = parseSemver(candidate);
  if (cand.major !== cur.major) return cand.major > cur.major;
  if (cand.minor !== cur.minor) return cand.minor > cur.minor;
  if (cand.patch !== cur.patch) return cand.patch > cur.patch;
  if (cur.pre && !cand.pre) return true;
  if (!cur.pre && cand.pre) return false;
  if (cur.pre && cand.pre) {
    return cand.pre.localeCompare(cur.pre, undefined, { numeric: true }) > 0;
  }
  return false;
}

// ==================== ZIP STORE SIMPLES (SEM DEPENDÊNCIA EXTRA) ====================
const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32Buffer(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

async function streamZipArchive(res, entries) {
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    if (!fs.existsSync(entry.filePath)) continue;
    const stat = fs.statSync(entry.filePath);
    if (!stat.isFile()) continue;

    const nameBuf = Buffer.from(sanitizeRelativePath(entry.archiveName), 'utf8');
    const crc = crc32Buffer(fs.readFileSync(entry.filePath));
    const size = stat.size;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32BE(0x504b0304, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8
    localHeader.writeUInt16LE(0, 8);    // STORE
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(size, 18);
    localHeader.writeUInt32LE(size, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    res.write(localHeader);
    res.write(nameBuf);

    await new Promise((resolve, reject) => {
      const readStream = fs.createReadStream(entry.filePath);
      readStream.on('error', reject);
      readStream.on('end', resolve);
      readStream.pipe(res, { end: false });
    });

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32BE(0x504b0102, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += 30 + nameBuf.length + size;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32BE(0x504b0506, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(Math.min(entries.length, 0xffff), 8);
  eocd.writeUInt16LE(Math.min(entries.length, 0xffff), 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  res.write(centralBuf);
  res.end(eocd);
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
  const instanceId = crypto.randomUUID();
  const lanPeers = new Map();
  let updateCache = { checkedAt: 0, payload: null };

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

  function getPeerList() {
    return Array.from(lanPeers.values()).map(({ id, name, ip, port: p, url, hasPassword, version }) => ({
      id,
      name,
      ip,
      port: p,
      url,
      hasPassword,
      version
    }));
  }

  function broadcastDevices() {
    broadcast({ type: 'devices_update', devices: getDeviceList() });
  }

  function broadcastPeers() {
    broadcast({ type: 'peers_update', peers: getPeerList() });
  }

  // ==================== DESCOBERTA UDP ENTRE PCs NA REDE ====================
  let udpSocket = null;
  let discoveryAnnounceTimer = null;
  let discoveryPruneTimer = null;

  function sendDiscoveryPing() {
    if (!udpSocket) return;
    const packet = Buffer.from(JSON.stringify({
      magic: 'LOCALSHARE_V1',
      id: instanceId,
      name: config.deviceName,
      port,
      hasPassword: Boolean(config.password),
      version: APP_VERSION
    }));

    const targets = new Set([
      '255.255.255.255',
      ...getLocalIPs().map((item) => item.broadcast).filter(Boolean)
    ]);

    for (const addr of targets) {
      try {
        udpSocket.send(packet, 0, packet.length, DISCOVERY_PORT, addr);
      } catch {
        // ignora interfaces indisponíveis
      }
    }
  }

  function startLanDiscovery() {
    try {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });

      sock.on('error', () => {
        // ignora bloqueio UDP
      });

      sock.on('message', (buf, rinfo) => {
        try {
          const msg = JSON.parse(buf.toString('utf8'));
          if (msg?.magic !== 'LOCALSHARE_V1' || !msg.id || msg.id === instanceId) return;
          if (!rinfo.address || rinfo.address === '127.0.0.1') return;

          const peerPort = Number(msg.port) || 53317;
          const next = {
            id: String(msg.id),
            name: String(msg.name || 'PC LocalShare').slice(0, 40),
            ip: rinfo.address,
            port: peerPort,
            url: `http://${rinfo.address}:${peerPort}`,
            hasPassword: Boolean(msg.hasPassword),
            version: String(msg.version || '').slice(0, 20),
            lastSeen: Date.now()
          };

          const prev = lanPeers.get(next.id);
          lanPeers.set(next.id, next);

          if (
            !prev ||
            prev.name !== next.name ||
            prev.ip !== next.ip ||
            prev.port !== next.port ||
            prev.hasPassword !== next.hasPassword
          ) {
            broadcastPeers();
          }
        } catch {
          // ignora pacotes malformados
        }
      });

      sock.bind(DISCOVERY_PORT, '0.0.0.0', () => {
        try {
          sock.setBroadcast(true);
        } catch {
          // segue sem broadcast
        }
        udpSocket = sock;
        sendDiscoveryPing();
      });

      discoveryAnnounceTimer = setInterval(sendDiscoveryPing, 4000);
      discoveryPruneTimer = setInterval(() => {
        const now = Date.now();
        let changed = false;
        for (const [id, peer] of lanPeers.entries()) {
          if (now - peer.lastSeen > 15000) {
            lanPeers.delete(id);
            changed = true;
          }
        }
        if (changed) broadcastPeers();
      }, 5000);
    } catch {
      // descoberta opcional
    }
  }

  startLanDiscovery();

  // ==================== WEBSOCKET ====================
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
    ws.send(JSON.stringify({ type: 'peers_update', peers: getPeerList() }));

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'rename' && typeof msg.name === 'string' && msg.name.trim()) {
          clientInfo.name = msg.name.trim().slice(0, 40);
          broadcastDevices();
        }
        if (msg.type === 'transfer_cancelled' && msg.transferId) {
          broadcast({
            type: 'transfer_done',
            transferId: String(msg.transferId),
            cancelled: true,
            sender: clientInfo.name
          });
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

  function requireAuth(req, res, next) {
    if (isAuthorized(req)) return next();
    res.status(401).json({ error: 'Senha necessária.' });
  }

  app.get('/api/status', (req, res) => {
    const ips = getLocalIPs();
    const urls = ips.map((item) => ({
      iface: item.iface,
      ip: item.address,
      url: `http://${item.address}:${port}`
    }));

    res.json({
      version: APP_VERSION,
      isHost: isLocalRequest(req),
      hasPassword: Boolean(config.password),
      authorized: isAuthorized(req),
      deviceName: config.deviceName,
      downloadsDir,
      port,
      urls,
      activeUrl: urls[0].url,
      peers: isAuthorized(req) ? getPeerList() : []
    });
  });

  app.get('/api/update-check', async (req, res) => {
    const force = req.query.force === '1';
    const now = Date.now();

    if (!force && updateCache.payload && now - updateCache.checkedAt < 15 * 60 * 1000) {
      return res.json(updateCache.payload);
    }

    try {
      const response = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=5`, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'LocalShare-UpdateChecker'
        },
        signal: AbortSignal.timeout(4500)
      });

      if (!response.ok) {
        return res.json({ ok: false, currentVersion: APP_VERSION, updateAvailable: false });
      }

      const releases = await response.json();
      const latest = Array.isArray(releases) ? releases.find((r) => !r.draft) : null;

      if (!latest || !latest.tag_name) {
        const emptyPayload = {
          ok: true,
          currentVersion: APP_VERSION,
          latestVersion: APP_VERSION,
          updateAvailable: false,
          releaseUrl: `https://github.com/${GITHUB_REPO}/releases`
        };
        updateCache = { checkedAt: now, payload: emptyPayload };
        return res.json(emptyPayload);
      }

      const exeAsset = Array.isArray(latest.assets)
        ? latest.assets.find((a) => typeof a.name === 'string' && a.name.toLowerCase().endsWith('.exe'))
        : null;

      const payload = {
        ok: true,
        currentVersion: APP_VERSION,
        latestVersion: latest.tag_name,
        updateAvailable: isNewerVersion(APP_VERSION, latest.tag_name),
        prerelease: Boolean(latest.prerelease),
        releaseUrl: latest.html_url || `https://github.com/${GITHUB_REPO}/releases`,
        downloadUrl: exeAsset?.browser_download_url || latest.html_url || `https://github.com/${GITHUB_REPO}/releases`
      };

      updateCache = { checkedAt: now, payload };
      res.json(payload);
    } catch {
      res.json({ ok: false, offline: true, currentVersion: APP_VERSION, updateAvailable: false });
    }
  });

  app.post('/api/auth', (req, res) => {
    const { password = '' } = req.body || {};
    if (!config.password || password === config.password) {
      return res.json({ ok: true, token: currentToken() });
    }
    res.status(401).json({ ok: false, error: 'Senha incorreta.' });
  });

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

  // Upload com suporte a pastas (caminhos relativos) + progresso ao vivo
  const storage = multer.diskStorage({
    destination: (req, file, cb) => {
      const idx = req._fileIndex || 0;
      const relPaths = req._utf8Paths || [];
      const relName = relPaths[idx] || Buffer.from(file.originalname, 'latin1').toString('utf8');
      const finalPath = getUniqueFilePath(downloadsDir, relName);

      req._resolvedFiles = req._resolvedFiles || [];
      req._resolvedFiles[idx] = {
        relativeName: path.relative(downloadsDir, finalPath).replace(/\\/g, '/'),
        displayName: sanitizeRelativePath(relName)
      };

      fs.mkdirSync(path.dirname(finalPath), { recursive: true });
      cb(null, path.dirname(finalPath));
    },
    filename: (req, _file, cb) => {
      const idx = req._fileIndex || 0;
      req._fileIndex = idx + 1;
      const info = req._resolvedFiles?.[idx];
      cb(null, path.basename(info?.relativeName || 'arquivo'));
    }
  });

  const upload = multer({ storage });

  app.post('/api/upload', requireAuth, (req, res) => {
    const transferId = String(req.headers['x-transfer-id'] || crypto.randomUUID());
    const sender = decodeURIComponent(String(req.headers['x-sender-name'] || 'Dispositivo')).slice(0, 40);
    const totalBytes = Number(req.headers['content-length']) || 0;
    const fileCount = Number(req.headers['x-file-count']) || 1;
    const targetDevice = decodeURIComponent(String(req.headers['x-target-device'] || '')).slice(0, 40);

    try {
      req._utf8Paths = req.headers['x-file-paths']
        ? JSON.parse(decodeURIComponent(String(req.headers['x-file-paths'])))
        : [];
    } catch {
      req._utf8Paths = [];
    }

    let receivedBytes = 0;
    const startedAt = Date.now();
    let lastEmit = 0;
    let aborted = false;

    req.on('aborted', () => {
      aborted = true;
      broadcast({ type: 'transfer_done', transferId, cancelled: true, sender });
    });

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
          targetDevice,
          fileCount,
          receivedBytes,
          totalBytes,
          percent,
          speedBps
        });
      }
    });

    upload.array('files', 500)(req, res, (err) => {
      if (aborted || res.headersSent) return;
      if (err) {
        broadcast({ type: 'transfer_done', transferId, ok: false, sender });
        return res.status(500).json({ error: 'Falha ao salvar arquivos.' });
      }

      const files = req.files || [];
      const created = files.map((file, idx) => {
        const meta = req._resolvedFiles?.[idx];
        const storedName = meta?.relativeName || file.filename;
        const name = meta?.displayName || file.filename;
        const isImage = /^image\//i.test(file.mimetype || '') || /\.(png|jpe?g|gif|webp|bmp)$/i.test(name);

        return {
          id: crypto.randomUUID(),
          type: 'file',
          name,
          storedName,
          isImage,
          size: file.size,
          mime: file.mimetype,
          sender,
          targetDevice,
          timestamp: Date.now()
        };
      });

      history = [...created.reverse(), ...history].slice(0, 200);
      saveJson(historyPath, history);

      broadcast({ type: 'transfer_done', transferId, ok: true, sender, targetDevice, count: created.length });
      broadcast({ type: 'history_update', history, latest: created[0] });
      res.json({ ok: true, files: created });
    });
  });

  // Download de arquivo por ID (com suporte a ?inline=1 para miniatura)
  app.get('/api/files/:id/download', requireAuth, (req, res) => {
    const item = history.find((h) => h.id === req.params.id && h.type === 'file');
    if (!item) return res.status(404).json({ error: 'Arquivo não encontrado.' });

    const filePath = path.join(downloadsDir, ...String(item.storedName || '').split('/'));
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Arquivo não encontrado na pasta de destino.' });
    }

    if (req.query.inline === '1') {
      return res.sendFile(filePath);
    }
    res.download(filePath, path.basename(item.name));
  });

  // Download em .ZIP de múltiplos arquivos do histórico
  app.post('/api/download-zip', requireAuth, async (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const items = ids
      .map((id) => history.find((h) => h.id === id && h.type === 'file'))
      .filter(Boolean);

    if (!items.length) {
      return res.status(400).json({ error: 'Nenhum arquivo válido selecionado.' });
    }

    const entries = items.map((item) => ({
      filePath: path.join(downloadsDir, ...String(item.storedName || '').split('/')),
      archiveName: item.name
    }));

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="LocalShare-arquivos.zip"');

    try {
      await streamZipArchive(res, entries);
    } catch {
      if (!res.headersSent) res.status(500).json({ error: 'Erro ao gerar ZIP.' });
    }
  });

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
      for (const [ws, info] of clients.entries()) {
        if (!info.isHost) ws.close(4001, 'Password updated');
      }
    }

    saveJson(configPath, config);
    broadcastDevices();
    sendDiscoveryPing();
    res.json({
      ok: true,
      deviceName: config.deviceName,
      hasPassword: Boolean(config.password)
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', resolve);
  });

  return {
    port,
    downloadsDir,
    getFilePathById: (id) => {
      const item = history.find((h) => h.id === id && h.type === 'file');
      return item ? path.join(downloadsDir, ...String(item.storedName || '').split('/')) : null;
    },
    close: () => {
      clearInterval(discoveryAnnounceTimer);
      clearInterval(discoveryPruneTimer);
      if (udpSocket) {
        try { udpSocket.close(); } catch {}
      }
      wss.close();
      server.close();
    }
  };
}

if (require.main === module) {
  startServer().then(({ port, downloadsDir }) => {
    const ips = getLocalIPs();
    console.log(`LocalShare v${APP_VERSION} rodando em: http://${ips[0].address}:${port}`);
    console.log(`Pasta de downloads: ${downloadsDir}`);
  });
}

module.exports = { startServer };