const $ = (id) => document.getElementById(id);

// ==================== TEMA (ESCURO / CLARO) ====================
const SUN_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2"></path><path d="M12 20v2"></path><path d="m4.93 4.93 1.41 1.41"></path><path d="m17.66 17.66 1.41 1.41"></path><path d="M2 12h2"></path><path d="M20 12h2"></path><path d="m6.34 17.66-1.41 1.41"></path><path d="m19.07 4.93-1.41 1.41"></path></svg>';
const MOON_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"></path></svg>';

function getPreferredTheme() {
  const saved = localStorage.getItem('ls_theme');
  if (saved === 'light' || saved === 'dark') return saved;
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches
    ? 'light'
    : 'dark';
}

function applyTheme(theme) {
  const resolved = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', resolved);
  localStorage.setItem('ls_theme', resolved);

  const nextLabel = resolved === 'light' ? 'Tema Escuro' : 'Tema Claro';
  if ($('themeLabel')) $('themeLabel').textContent = nextLabel;
  if ($('themeIcon')) $('themeIcon').innerHTML = resolved === 'light' ? MOON_ICON : SUN_ICON;
  if ($('settingsThemeBtn')) $('settingsThemeBtn').textContent = `Mudar para ${nextLabel}`;
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') || 'dark';
  applyTheme(current === 'dark' ? 'light' : 'dark');
}

applyTheme(getPreferredTheme());

if ($('themeToggleBtn')) $('themeToggleBtn').onclick = toggleTheme;
if ($('settingsThemeBtn')) $('settingsThemeBtn').onclick = toggleTheme;

// ==================== ESTADO E UTILITÁRIOS ====================
const state = {
  token: sessionStorage.getItem('ls_token') || '',
  version: '0.2.0-beta',
  isHost: false,
  hasPassword: false,
  deviceName: localStorage.getItem('ls_name') || detectDeviceName(),
  targetDevice: '',
  history: [],
  selectedIds: new Set(),
  peers: [],
  queue: [],
  activeXhr: null,
  activeTransferId: '',
  ws: null
};

function detectDeviceName() {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return 'Celular Android';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Windows/i.test(ua)) return 'PC Windows';
  if (/Mac/i.test(ua)) return 'Mac';
  return 'Dispositivo';
}

function detectDeviceType() {
  return /Android|iPhone|iPad/i.test(navigator.userAgent) ? 'mobile' : 'desktop';
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&' + 'amp;')
    .replace(/</g, '&' + 'lt;')
    .replace(/>/g, '&' + 'gt;')
    .replace(/"/g, '&' + 'quot;')
    .replace(/'/g, '&' + '#39;');
}

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function formatTime(ts) {
  return new Date(ts).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

let toastTimer;
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 3200);
}

function authHeaders(extra = {}) {
  return {
    ...(state.token ? { 'x-access-token': state.token } : {}),
    ...extra
  };
}

// ==================== NAVEGAÇÃO ====================
function openTab(tabName) {
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabName}`));
}

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.onclick = () => openTab(btn.dataset.tab);
});

// ==================== INICIALIZAÇÃO ====================
async function init() {
  const res = await fetch('/api/status', { headers: authHeaders() });
  const info = await res.json();

  state.version = info.version || state.version;
  state.isHost = info.isHost;
  state.hasPassword = info.hasPassword;

  if ($('currentVersionBadge')) {
    $('currentVersionBadge').textContent = `v${state.version.replace(/^v/i, '')}`;
  }

  if (info.isHost) {
    state.deviceName = info.deviceName;
    $('hostBadge').textContent = 'PC Principal';
    $('hostSettingsCard').hidden = false;
    $('downloadsPathInfo').textContent = `Pasta de salvamento: ${info.downloadsDir}`;
    if (window.localShareDesktop?.isDesktop) {
      $('openFolderBtn').hidden = false;
    }
  }

  $('myDeviceName').value = state.deviceName;
  $('lockNotice').hidden = !info.hasPassword;

  if (info.urls.length > 1) {
    $('ipSelectorWrap').hidden = false;
    $('ipSelect').innerHTML = info.urls
      .map((u) => `<option value="${escapeHtml(u.ip)}">${escapeHtml(u.iface)} — ${escapeHtml(u.ip)}</option>`)
      .join('');
    $('ipSelect').onchange = () => loadQR($('ipSelect').value);
  }
  await loadQR(info.urls[0].ip);

  if (!info.authorized) {
    $('authModal').hidden = false;
    $('authPasswordInput').focus();
    return;
  }

  $('authModal').hidden = true;
  renderPeers(info.peers || []);
  await loadHistory();
  connectWS();

  if (info.isHost) {
    checkForUpdates(false);
  }
}

async function loadQR(ip) {
  const res = await fetch(`/api/qr?ip=${encodeURIComponent(ip)}`);
  const data = await res.json();
  $('qrImage').src = data.qrDataUrl;
  $('accessUrl').textContent = data.url;
}

// ==================== VERIFICADOR DE ATUALIZAÇÕES ====================
async function checkForUpdates(manual = false) {
  if (manual && $('checkUpdateBtn')) {
    $('checkUpdateBtn').disabled = true;
    $('updateStatusText').textContent = 'Consultando GitHub Releases...';
  }

  try {
    const res = await fetch(`/api/update-check${manual ? '?force=1' : ''}`);
    const data = await res.json();

    if (data.offline || !data.ok) {
      if (manual) {
        $('updateStatusText').textContent = 'Sem acesso ao GitHub no momento (modo rede local offline).';
        showToast('Não foi possível consultar o GitHub agora.');
      }
      return;
    }

    if (data.updateAvailable) {
      const dismissed = sessionStorage.getItem('ls_dismissed_update');
      $('updateBannerText').textContent = `Nova versão disponível: ${data.latestVersion}`;
      $('updateBannerLink').href = data.downloadUrl || data.releaseUrl;
      if (manual || dismissed !== data.latestVersion) {
        $('updateBanner').hidden = false;
      }
      $('updateStatusText').textContent = `Nova versão encontrada (${data.latestVersion})!`;
      if (manual) showToast(`Nova versão ${data.latestVersion} disponível!`);
    } else {
      $('updateStatusText').textContent = `Você já está na versão mais recente (v${String(data.currentVersion).replace(/^v/i, '')}).`;
      if (manual) showToast('Seu LocalShare já está atualizado!');
    }
  } catch {
    if (manual) {
      $('updateStatusText').textContent = 'Não foi possível verificar atualizações.';
    }
  } finally {
    if (manual && $('checkUpdateBtn')) {
      $('checkUpdateBtn').disabled = false;
    }
  }
}

$('checkUpdateBtn').onclick = () => checkForUpdates(true);

$('dismissUpdateBtn').onclick = () => {
  const txt = $('updateBannerText').textContent || '';
  const tag = txt.split(':').pop().trim();
  if (tag) sessionStorage.setItem('ls_dismissed_update', tag);
  $('updateBanner').hidden = true;
};

// ==================== AUTENTICAÇÃO ====================
$('authSubmitBtn').onclick = async () => {
  const password = $('authPasswordInput').value;
  $('authError').textContent = '';
  const res = await fetch('/api/auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password })
  });
  const data = await res.json();
  if (!res.ok) {
    $('authError').textContent = data.error || 'Senha incorreta.';
    return;
  }
  state.token = data.token;
  sessionStorage.setItem('ls_token', data.token);
  $('authPasswordInput').value = '';
  await init();
};

$('authPasswordInput').onkeydown = (e) => {
  if (e.key === 'Enter') $('authSubmitBtn').click();
};

// ==================== WEBSOCKET ====================
function connectWS() {
  if (state.ws) state.ws.close();
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const params = new URLSearchParams({
    token: state.token,
    name: state.deviceName,
    type: detectDeviceType()
  });

  const ws = new WebSocket(`${proto}://${location.host}/ws?${params}`);
  state.ws = ws;

  ws.onopen = () => {
    $('wsDot').classList.add('online');
    $('wsText').textContent = 'Conectado na rede';
  };

  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'devices_update') renderDevices(msg.devices);
    if (msg.type === 'peers_update') renderPeers(msg.peers);
    if (msg.type === 'history_update') {
      state.history = msg.history;
      renderHistory();
      if (msg.latest && msg.latest.sender !== state.deviceName) {
        const destTxt = msg.latest.targetDevice ? ` para ${msg.latest.targetDevice}` : '';
        showToast(`Novo item de ${msg.latest.sender}${destTxt}`);
      }
    }
    if (msg.type === 'transfer_progress') {
      const destTxt = msg.targetDevice ? ` → ${msg.targetDevice}` : '';
      showLiveProgress(
        `Recebendo ${msg.fileCount} item(ns) de ${msg.sender}${destTxt}`,
        msg.percent,
        `${msg.percent}% • ${formatBytes(msg.speedBps)}/s`,
        false
      );
    }
    if (msg.type === 'transfer_done') {
      hideLiveProgress();
      if (msg.cancelled && msg.sender !== state.deviceName) {
        showToast(`Envio cancelado por ${msg.sender}`);
      }
    }
  };

  ws.onclose = (ev) => {
    $('wsDot').classList.remove('online');
    if (ev.code === 4001) {
      sessionStorage.removeItem('ls_token');
      state.token = '';
      $('wsText').textContent = 'Senha exigida';
      $('authModal').hidden = false;
      return;
    }
    $('wsText').textContent = 'Reconectando...';
    setTimeout(connectWS, 2500);
  };
}

function showLiveProgress(title, percent, stats, canCancel) {
  $('liveTransfer').hidden = false;
  $('liveTitle').textContent = title;
  $('liveStats').textContent = stats;
  $('liveBar').style.width = `${percent}%`;
  $('cancelTransferBtn').hidden = !canCancel;
}

function hideLiveProgress() {
  $('liveTransfer').hidden = true;
  state.activeXhr = null;
  state.activeTransferId = '';
}

$('cancelTransferBtn').onclick = () => {
  if (state.activeXhr) {
    const tid = state.activeTransferId;
    state.activeXhr.abort();
    state.activeXhr = null;
    if (tid && state.ws?.readyState === 1) {
      state.ws.send(JSON.stringify({ type: 'transfer_cancelled', transferId: tid }));
    }
    hideLiveProgress();
    $('sendQueueBtn').disabled = false;
    showToast('Transferência cancelada.');
  }
};

// ==================== DISPOSITIVOS E ENVIO DIRETO ====================
function setTargetDevice(name) {
  state.targetDevice = name || '';
  if (state.targetDevice) {
    $('targetSubtitle').textContent = `Destino selecionado: ${state.targetDevice}`;
    $('clearTargetBtn').hidden = false;
  } else {
    $('targetSubtitle').textContent = 'Envie arquivos, pastas inteiras, textos ou links.';
    $('clearTargetBtn').hidden = true;
  }
}

$('clearTargetBtn').onclick = () => setTargetDevice('');

function renderDevices(devices) {
  $('deviceCount').textContent = devices.length;
  if (!devices.length) {
    $('deviceList').innerHTML = '<p class="muted">Nenhum dispositivo conectado ainda.</p>';
    return;
  }

  $('deviceList').innerHTML = devices.map((d) => {
    const canDirectSend = !d.isHost && d.name !== state.deviceName;
    return `
      <div class="device-item">
        <div class="device-meta">
          <strong>${d.deviceType === 'mobile' ? '📱' : '💻'} ${escapeHtml(d.name)}</strong>
          <small>${d.isHost ? 'PC Principal' : escapeHtml(d.ip)}</small>
        </div>
        <div class="row-actions">
          ${canDirectSend ? `<button class="btn-small" type="button" data-send-to="${escapeHtml(d.name)}">Enviar aqui</button>` : `<span class="pill">${d.isHost ? 'Host' : 'Online'}</span>`}
        </div>
      </div>
    `;
  }).join('');
}

$('deviceList').onclick = (e) => {
  const btn = e.target.closest('[data-send-to]');
  if (!btn) return;
  setTargetDevice(btn.dataset.sendTo);
  openTab('send');
  showToast(`Destino definido para ${btn.dataset.sendTo}`);
};

function renderPeers(peers) {
  state.peers = peers || [];
  $('peerCount').textContent = state.peers.length;
  if (!state.peers.length) {
    $('peerList').innerHTML = '<p class="muted">Nenhum outro PC com LocalShare aberto foi detectado neste Wi-Fi.</p>';
    return;
  }

  $('peerList').innerHTML = state.peers.map((p) => `
    <div class="device-item">
      <div class="device-meta">
        <strong>🖥️ ${escapeHtml(p.name)} ${p.hasPassword ? '🔒' : ''}</strong>
        <small>${escapeHtml(p.ip)}:${escapeHtml(p.port)}</small>
      </div>
      <a class="btn-small link-btn" href="${escapeHtml(p.url)}" target="_blank" rel="noopener">Abrir PC</a>
    </div>
  `).join('');
}

// ==================== ENVIO DE ARQUIVOS E PASTAS ====================
function addFilesToQueue(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  for (const f of files) {
    const relPath = f.webkitRelativePath || f.name;
    state.queue.push({ file: f, relPath });
  }
  renderQueue();
}

function renderQueue() {
  $('queueBox').hidden = state.queue.length === 0;
  const total = state.queue.reduce((acc, item) => acc + item.file.size, 0);
  $('queueTitle').textContent = `${state.queue.length} item(ns) — ${formatBytes(total)}`;
  $('queueList').innerHTML = state.queue
    .map((item) => `<li><span>${escapeHtml(item.relPath)}</span><span class="muted">${formatBytes(item.file.size)}</span></li>`)
    .join('');
}

$('pickFilesBtn').onclick = () => $('fileInput').click();
$('pickFolderBtn').onclick = () => $('folderInput').click();
$('dropZone').onclick = () => $('fileInput').click();

$('fileInput').onchange = (e) => {
  addFilesToQueue(e.target.files);
  e.target.value = '';
};

$('folderInput').onchange = (e) => {
  addFilesToQueue(e.target.files);
  e.target.value = '';
};

$('dropZone').ondragover = (e) => {
  e.preventDefault();
  $('dropZone').classList.add('dragover');
};
$('dropZone').ondragleave = () => $('dropZone').classList.remove('dragover');
$('dropZone').ondrop = (e) => {
  e.preventDefault();
  $('dropZone').classList.remove('dragover');
  addFilesToQueue(e.dataTransfer.files);
};

$('clearQueueBtn').onclick = () => {
  state.queue = [];
  renderQueue();
};

$('sendQueueBtn').onclick = () => {
  if (!state.queue.length || state.activeXhr) return;
  const batch = [...state.queue];
  const formData = new FormData();
  const relPaths = batch.map((item) => item.relPath);
  batch.forEach((item) => formData.append('files', item.file, item.file.name));

  const transferId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const xhr = new XMLHttpRequest();
  const startedAt = Date.now();

  state.activeXhr = xhr;
  state.activeTransferId = transferId;
  $('sendQueueBtn').disabled = true;

  xhr.upload.onprogress = (e) => {
    if (!e.lengthComputable) return;
    const percent = Math.round((e.loaded / e.total) * 100);
    const elapsed = Math.max((Date.now() - startedAt) / 1000, 0.1);
    const speed = e.loaded / elapsed;
    showLiveProgress(
      `Enviando ${batch.length} item(ns)...`,
      percent,
      `${percent}% • ${formatBytes(e.loaded)} / ${formatBytes(e.total)} • ${formatBytes(speed)}/s`,
      true
    );
  };

  xhr.onload = () => {
    $('sendQueueBtn').disabled = false;
    hideLiveProgress();
    if (xhr.status >= 200 && xhr.status < 300) {
      state.queue = [];
      renderQueue();
      showToast('Envio concluído!');
      loadHistory();
    } else {
      showToast('Erro ao enviar arquivos.');
    }
  };

  xhr.onerror = () => {
    $('sendQueueBtn').disabled = false;
    hideLiveProgress();
    showToast('Falha de rede durante o envio.');
  };

  xhr.open('POST', '/api/upload');
  if (state.token) xhr.setRequestHeader('x-access-token', state.token);
  xhr.setRequestHeader('x-transfer-id', transferId);
  xhr.setRequestHeader('x-sender-name', encodeURIComponent(state.deviceName));
  xhr.setRequestHeader('x-target-device', encodeURIComponent(state.targetDevice));
  xhr.setRequestHeader('x-file-count', String(batch.length));
  xhr.setRequestHeader('x-file-paths', encodeURIComponent(JSON.stringify(relPaths)));
  xhr.send(formData);
};

// ==================== TEXTO RÁPIDO ====================
$('pasteTextBtn').onclick = async () => {
  try {
    const clip = await navigator.clipboard.readText();
    if (!clip.trim()) return showToast('Área de transferência vazia.');
    $('quickText').value = clip;
    await sendQuickText();
  } catch {
    $('quickText').focus();
    showToast('Cole manualmente no campo de texto abaixo.');
  }
};

async function sendQuickText() {
  const text = $('quickText').value.trim();
  if (!text) return;
  const res = await fetch('/api/text', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ text, sender: state.deviceName })
  });
  if (res.ok) {
    $('quickText').value = '';
    showToast('Texto compartilhado na rede!');
    loadHistory();
  }
}

$('sendTextBtn').onclick = sendQuickText;

// ==================== HISTÓRICO, MINIATURAS E .ZIP ====================
async function loadHistory() {
  const res = await fetch('/api/history', { headers: authHeaders() });
  if (!res.ok) return;
  const data = await res.json();
  state.history = data.history || [];
  renderHistory();
}

function updateZipButton() {
  const count = state.selectedIds.size;
  $('downloadZipBtn').disabled = count === 0;
  $('downloadZipBtn').textContent = count > 0
    ? `Baixar selecionados (${count} .ZIP)`
    : 'Baixar selecionados (.ZIP)';
}

function renderHistory() {
  $('historyCount').textContent = state.history.length;
  const query = ($('historySearch').value || '').toLowerCase();
  const filtered = state.history.filter((item) =>
    `${item.name} ${item.sender} ${item.text || ''}`.toLowerCase().includes(query)
  );

  if (!filtered.length) {
    $('historyList').innerHTML = '<div class="card"><p class="muted">Nenhuma transferência encontrada.</p></div>';
    updateZipButton();
    return;
  }

  const tokenQuery = state.token ? `?token=${encodeURIComponent(state.token)}` : '';
  const inlineQuery = state.token ? `?inline=1&token=${encodeURIComponent(state.token)}` : '?inline=1';

  $('historyList').innerHTML = filtered.map((item) => {
    const isFile = item.type === 'file';
    const checked = state.selectedIds.has(item.id) ? 'checked' : '';
    const isImg = isFile && (item.isImage || /\.(png|jpe?g|gif|webp|bmp)$/i.test(item.name));
    const destLabel = item.targetDevice ? ` → ${escapeHtml(item.targetDevice)}` : '';

    const thumbHtml = isImg
      ? `<img class="history-thumb" src="/api/files/${item.id}/download${inlineQuery}" alt="${escapeHtml(item.name)}" loading="lazy" onerror="this.remove()">`
      : '';

    const checkboxHtml = isFile
      ? `<input class="history-check" type="checkbox" data-select="${item.id}" ${checked} aria-label="Selecionar ${escapeHtml(item.name)}">`
      : '';

    const actions = isFile
      ? `
        <a class="btn-small link-btn" href="/api/files/${item.id}/download${tokenQuery}">Baixar</a>
        ${window.localShareDesktop?.isDesktop ? `<button class="btn-ghost" type="button" data-open="${item.id}">Abrir pasta</button>` : ''}
      `
      : `<button class="btn-small" type="button" data-copy-id="${item.id}">Copiar texto</button>`;

    return `
      <div class="history-item">
        <div class="history-main">
          ${checkboxHtml}
          ${thumbHtml}
          <div class="history-info">
            <div class="history-name">${isFile ? '📄' : '💬'} ${escapeHtml(item.name)}</div>
            <div class="history-meta">
              Por ${escapeHtml(item.sender)}${destLabel} • ${formatBytes(item.size)} • ${formatTime(item.timestamp)}
            </div>
            ${!isFile ? `<pre class="history-text-preview">${escapeHtml(item.text)}</pre>` : ''}
          </div>
        </div>
        <div class="row-actions">
          ${actions}
          <button class="btn-danger-ghost" type="button" data-del="${item.id}">Remover</button>
        </div>
      </div>
    `;
  }).join('');

  updateZipButton();
}

$('historySearch').oninput = renderHistory;

$('historyList').onchange = (e) => {
  const cb = e.target.closest('[data-select]');
  if (!cb) return;
  const id = cb.dataset.select;
  if (cb.checked) state.selectedIds.add(id);
  else state.selectedIds.delete(id);
  updateZipButton();
};

$('historyList').onclick = async (e) => {
  const actionBtn = e.target.closest('[data-open], [data-copy-id], [data-del]');
  if (!actionBtn) return;

  const openId = actionBtn.dataset.open;
  if (openId && window.localShareDesktop) {
    await window.localShareDesktop.showFile(openId);
    return;
  }

  const copyId = actionBtn.dataset.copyId;
  if (copyId) {
    const item = state.history.find((h) => h.id === copyId);
    if (item?.text) {
      await navigator.clipboard.writeText(item.text).catch(() => {});
      showToast('Texto copiado!');
    }
    return;
  }

  const delId = actionBtn.dataset.del;
  if (delId) {
    state.selectedIds.delete(delId);
    await fetch(`/api/history/${delId}`, { method: 'DELETE', headers: authHeaders() });
    loadHistory();
  }
};

$('downloadZipBtn').onclick = async () => {
  const ids = Array.from(state.selectedIds);
  if (!ids.length) return;

  $('downloadZipBtn').disabled = true;
  try {
    const res = await fetch('/api/download-zip', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ ids })
    });
    if (!res.ok) {
      showToast('Não foi possível gerar o ZIP.');
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'LocalShare-arquivos.zip';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('Download do .ZIP iniciado!');
  } finally {
    updateZipButton();
  }
};

$('clearHistoryBtn').onclick = async () => {
  state.selectedIds.clear();
  await fetch('/api/history', { method: 'DELETE', headers: authHeaders() });
  loadHistory();
  showToast('Lista limpa (arquivos permanecem na pasta de destino).');
};

// ==================== AÇÕES E CONFIGURAÇÕES ====================
$('copyUrlBtn').onclick = async () => {
  await navigator.clipboard.writeText($('accessUrl').textContent).catch(() => {});
  showToast('Endereço copiado!');
};

$('openFolderBtn').onclick = () => window.localShareDesktop?.openDownloads();

$('saveMyNameBtn').onclick = async () => {
  const name = $('myDeviceName').value.trim();
  if (!name) return;
  state.deviceName = name;
  localStorage.setItem('ls_name', name);

  if (state.isHost) {
    await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceName: name })
    });
  } else if (state.ws?.readyState === 1) {
    state.ws.send(JSON.stringify({ type: 'rename', name }));
  }
  showToast('Nome atualizado!');
};

$('saveHostSettingsBtn').onclick = async () => {
  const password = $('hostPassword').value;
  const res = await fetch('/api/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password })
  });
  if (res.ok) {
    $('lockNotice').hidden = !password.trim();
    showToast(password.trim() ? 'Proteção por senha ativada!' : 'Senha removida.');
  }
};

$('removePasswordBtn').onclick = async () => {
  $('hostPassword').value = '';
  await $('saveHostSettingsBtn').click();
};

init();