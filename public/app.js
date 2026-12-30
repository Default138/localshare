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
  isHost: false,
  hasPassword: false,
  deviceName: localStorage.getItem('ls_name') || detectDeviceName(),
  history: [],
  queue: [],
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
document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    $(`tab-${btn.dataset.tab}`).classList.add('active');
  };
});

// ==================== INICIALIZAÇÃO ====================
async function init() {
  const res = await fetch('/api/status', { headers: authHeaders() });
  const info = await res.json();

  state.isHost = info.isHost;
  state.hasPassword = info.hasPassword;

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
  await loadHistory();
  connectWS();
}

async function loadQR(ip) {
  const res = await fetch(`/api/qr?ip=${encodeURIComponent(ip)}`);
  const data = await res.json();
  $('qrImage').src = data.qrDataUrl;
  $('accessUrl').textContent = data.url;
}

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
    if (msg.type === 'history_update') {
      state.history = msg.history;
      renderHistory();
      if (msg.latest && msg.latest.sender !== state.deviceName) {
        showToast(`Novo item recebido de ${msg.latest.sender}`);
      }
    }
    if (msg.type === 'transfer_progress') {
      showLiveProgress(
        `Recebendo ${msg.fileCount} arquivo(s) de ${msg.sender}`,
        msg.percent,
        `${msg.percent}% • ${formatBytes(msg.speedBps)}/s`
      );
    }
    if (msg.type === 'transfer_done') {
      hideLiveProgress();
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

function showLiveProgress(title, percent, stats) {
  $('liveTransfer').hidden = false;
  $('liveTitle').textContent = title;
  $('liveStats').textContent = stats;
  $('liveBar').style.width = `${percent}%`;
}

function hideLiveProgress() {
  $('liveTransfer').hidden = true;
}

function renderDevices(devices) {
  $('deviceCount').textContent = devices.length;
  if (!devices.length) {
    $('deviceList').innerHTML = '<p class="muted">Nenhum dispositivo conectado ainda.</p>';
    return;
  }

  $('deviceList').innerHTML = devices.map((d) => `
    <div class="device-item">
      <div class="device-meta">
        <strong>${d.deviceType === 'mobile' ? '📱' : '💻'} ${escapeHtml(d.name)}</strong>
        <small>${d.isHost ? 'PC Principal' : escapeHtml(d.ip)}</small>
      </div>
      <span class="pill">${d.isHost ? 'Host' : 'Online'}</span>
    </div>
  `).join('');
}

// ==================== ENVIO DE ARQUIVOS ====================
function addFilesToQueue(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  state.queue.push(...files);
  renderQueue();
}

function renderQueue() {
  $('queueBox').hidden = state.queue.length === 0;
  const total = state.queue.reduce((acc, f) => acc + f.size, 0);
  $('queueTitle').textContent = `${state.queue.length} arquivo(s) — ${formatBytes(total)}`;
  $('queueList').innerHTML = state.queue
    .map((f) => `<li><span>${escapeHtml(f.name)}</span><span class="muted">${formatBytes(f.size)}</span></li>`)
    .join('');
}

$('pickFilesBtn').onclick = () => $('fileInput').click();
$('dropZone').onclick = () => $('fileInput').click();
$('fileInput').onchange = (e) => {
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
  if (!state.queue.length) return;
  const files = [...state.queue];
  const formData = new FormData();
  const names = files.map((f) => f.name);
  files.forEach((f) => formData.append('files', f, f.name));

  const xhr = new XMLHttpRequest();
  const startedAt = Date.now();

  $('sendQueueBtn').disabled = true;

  xhr.upload.onprogress = (e) => {
    if (!e.lengthComputable) return;
    const percent = Math.round((e.loaded / e.total) * 100);
    const elapsed = Math.max((Date.now() - startedAt) / 1000, 0.1);
    const speed = e.loaded / elapsed;
    showLiveProgress(
      `Enviando ${files.length} arquivo(s)...`,
      percent,
      `${percent}% • ${formatBytes(e.loaded)} / ${formatBytes(e.total)} • ${formatBytes(speed)}/s`
    );
  };

  xhr.onload = () => {
    $('sendQueueBtn').disabled = false;
    hideLiveProgress();
    if (xhr.status >= 200 && xhr.status < 300) {
      state.queue = [];
      renderQueue();
      showToast('Arquivos enviados com sucesso!');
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
  xhr.setRequestHeader('x-transfer-id', `${Date.now()}-${Math.random()}`);
  xhr.setRequestHeader('x-sender-name', encodeURIComponent(state.deviceName));
  xhr.setRequestHeader('x-file-count', String(files.length));
  xhr.setRequestHeader('x-file-names', encodeURIComponent(JSON.stringify(names)));
  xhr.send(formData);
};

// ==================== TEXTO RÁPIDO ====================
$('focusTextBtn').onclick = () => $('quickText').focus();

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

// ==================== HISTÓRICO ====================
async function loadHistory() {
  const res = await fetch('/api/history', { headers: authHeaders() });
  if (!res.ok) return;
  const data = await res.json();
  state.history = data.history || [];
  renderHistory();
}

function renderHistory() {
  $('historyCount').textContent = state.history.length;
  const query = ($('historySearch').value || '').toLowerCase();
  const filtered = state.history.filter((item) =>
    `${item.name} ${item.sender} ${item.text || ''}`.toLowerCase().includes(query)
  );

  if (!filtered.length) {
    $('historyList').innerHTML = '<div class="card"><p class="muted">Nenhuma transferência encontrada.</p></div>';
    return;
  }

  const tokenQuery = state.token ? `?token=${encodeURIComponent(state.token)}` : '';

  $('historyList').innerHTML = filtered.map((item) => {
    const isFile = item.type === 'file';
    const actions = isFile
      ? `
        <a class="btn-small" style="text-decoration:none" href="/api/files/${item.id}/download${tokenQuery}">Baixar</a>
        ${window.localShareDesktop?.isDesktop ? `<button class="btn-ghost" type="button" data-open="${item.id}">Abrir pasta</button>` : ''}
      `
      : `<button class="btn-small" type="button" data-copy-id="${item.id}">Copiar texto</button>`;

    return `
      <div class="history-item">
        <div class="history-info">
          <div class="history-name">${isFile ? '📄' : '💬'} ${escapeHtml(item.name)}</div>
          <div class="history-meta">
            Por ${escapeHtml(item.sender)} • ${formatBytes(item.size)} • ${formatTime(item.timestamp)}
          </div>
          ${!isFile ? `<pre class="history-text-preview">${escapeHtml(item.text)}</pre>` : ''}
        </div>
        <div class="row-actions">
          ${actions}
          <button class="btn-danger-ghost" type="button" data-del="${item.id}">Remover</button>
        </div>
      </div>
    `;
  }).join('');
}

$('historySearch').oninput = renderHistory;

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
    await fetch(`/api/history/${delId}`, { method: 'DELETE', headers: authHeaders() });
    loadHistory();
  }
};

$('clearHistoryBtn').onclick = async () => {
  await fetch('/api/history', { method: 'DELETE', headers: authHeaders() });
  loadHistory();
  showToast('Lista limpa (arquivos permanecem na pasta Downloads/LocalShare).');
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