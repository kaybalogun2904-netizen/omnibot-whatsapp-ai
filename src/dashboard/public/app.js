const state = {
  status: null,
  users: [],
  commands: { builtIn: [], custom: [] },
  logs: [],
  activeTab: 'overview',
  pollTimer: null,
};

const FEATURE_LABELS = {
  ai: 'Gemini AI Chat',
  webSearch: 'Web Search',
  imageGen: 'Image Generation',
  imageAnalysis: 'Image Vision',
  pdfAnalysis: 'PDF Analysis',
  voiceTranscription: 'Voice Transcription',
  tts: 'Text-to-Speech',
  weather: 'Weather',
  news: 'News Headlines',
  currency: 'Currency FX',
  calc: 'Calculator',
  qr: 'QR Generator',
  urlSummary: 'URL Summarizer',
  reminders: 'Reminders',
  notes: 'Notes',
  todos: 'To-Do List',
  groupAssistant: 'Group Assistant',
  customCommands: 'Custom Commands',
  autoAiDm: 'Auto-AI in DMs',
  respondToSelf: 'Respond to Own Msgs',
};

function $(id) {
  return document.getElementById(id);
}

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 2800);
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  if (res.status === 401) {
    showLogin();
    throw new Error('Unauthorized');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function showLogin() {
  if (state.pollTimer) clearInterval(state.pollTimer);
  $('appShell').classList.add('hidden');
  $('loginView').classList.remove('hidden');
}

function showApp() {
  $('loginView').classList.add('hidden');
  $('appShell').classList.remove('hidden');
  refreshAll();
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = setInterval(refreshStatusAndLogs, 4000);
}

async function checkAuth() {
  const res = await fetch('/api/auth/status', { credentials: 'same-origin' });
  const data = await res.json();
  if (data.authenticated) {
    showApp();
  } else {
    showLogin();
  }
}

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('loginError').classList.add('hidden');
  try {
    const token = $('loginToken').value.trim();
    await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ token }),
    });
    $('loginToken').value = '';
    showApp();
  } catch (err) {
    $('loginError').textContent = err.message;
    $('loginError').classList.remove('hidden');
  }
});

$('logoutBtn').addEventListener('click', async () => {
  await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
  showLogin();
});

$('navTabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.nav-btn');
  if (!btn) return;
  const tab = btn.dataset.tab;
  state.activeTab = tab;
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b === btn));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`));
  $('pageTitle').textContent = btn.textContent;
});

async function refreshStatusAndLogs() {
  try {
    const [status, logsData] = await Promise.all([api('/api/status'), api('/api/logs?limit=100')]);
    state.status = status;
    state.logs = logsData.runtimeLogs || [];
    renderOverview();
    renderLogs();
  } catch {
    // Handled by api()
  }
}

async function refreshAll() {
  await refreshStatusAndLogs();
  try {
    const [usersData, cmdsData] = await Promise.all([api('/api/users'), api('/api/commands')]);
    state.users = usersData.users || [];
    state.commands = cmdsData;
    renderUsers();
    renderCommands();
    populateSettingsForm();
  } catch {
    // Handled by api()
  }
}

function renderOverview() {
  const s = state.status;
  if (!s) return;

  const wa = s.whatsapp || {};
  $('sidebarBotName').textContent = s.config.botName;
  $('uptimeChip').textContent = `Uptime: ${s.uptimeSec}s`;
  $('ramChip').textContent = `RAM: ${s.memory.rssMb} MB`;

  const dot = $('waDot');
  dot.className = 'dot ' + (wa.state === 'connected' ? 'online' : wa.state === 'qr' || wa.state === 'pairing' ? 'warn' : 'offline');
  $('waStateLabel').textContent = wa.state || 'unknown';

  $('statWa').textContent = (wa.state || 'unknown').toUpperCase();
  $('statWaUser').textContent = wa.connectedUser?.id || 'Not linked yet';

  $('statAiModel').textContent = s.config.aiSettings.model;
  $('statAiReady').textContent = s.config.geminiConfigured ? 'Gemini API Key active' : 'API Key missing';

  $('statMsgsToday').textContent = s.stats.today.messages_in || 0;
  $('statAiToday').textContent = `${s.stats.today.ai_requests || 0} AI calls today`;
  $('statUsers').textContent = s.stats.userCount || 0;
  $('statReminders').textContent = `${s.stats.pendingReminders || 0} pending reminders`;

  $('sysMode').textContent = wa.mode || s.config.whatsappMode;
  $('sysNode').textContent = s.nodeVersion;
  $('sysPlatform').textContent = s.platform;
  $('sysPrefix').textContent = s.config.prefix;
  $('sysReconnect').textContent = wa.reconnectAttempt || 0;
  $('sysLastErr').textContent = wa.lastError || 'None';

  const qrBox = $('qrContainer');
  if (wa.state === 'connected') {
    qrBox.innerHTML = `<p><strong>Connected</strong><br/><span class="muted">${escapeHtml(
      wa.connectedUser?.id || ''
    )}</span></p>`;
  } else if (wa.qrDataUrl) {
    qrBox.innerHTML = `<img src="${wa.qrDataUrl}" alt="WhatsApp QR Code" /><p class="muted">WhatsApp &rarr; Linked Devices &rarr; Link a Device</p>`;
  } else {
    qrBox.innerHTML = `<p class="muted">Status: ${escapeHtml(wa.state || 'waiting')}...</p>`;
  }

  const pairBanner = $('pairCodeDisplay');
  if (wa.pairingCode && wa.state !== 'connected') {
    pairBanner.textContent = `Pairing Code: ${wa.pairingCode}`;
    pairBanner.classList.remove('hidden');
  } else {
    pairBanner.classList.add('hidden');
  }
}

function renderUsers() {
  const query = $('userSearch').value.trim().toLowerCase();
  const body = $('usersBody');
  const filtered = state.users.filter(
    (u) => !query || (u.name || '').toLowerCase().includes(query) || (u.phone || '').includes(query)
  );
  if (!filtered.length) {
    body.innerHTML = `<tr><td colspan="6" class="muted">No users recorded yet.</td></tr>`;
    return;
  }
  body.innerHTML = filtered
    .map(
      (u) => `
    <tr>
      <td><strong>${escapeHtml(u.name || 'User')}</strong><br/><span class="muted">${escapeHtml(u.phone)}</span></td>
      <td>${escapeHtml(u.role)}</td>
      <td>${u.message_count} / ${u.ai_count}</td>
      <td>${escapeHtml(u.persona || 'default')}</td>
      <td>${u.is_banned ? '<span class="badge ban">Banned</span>' : '<span class="badge ok">Active</span>'}</td>
      <td>
        <button class="btn small" data-action="ban" data-jid="${encodeURIComponent(u.jid)}" data-banned="${u.is_banned}">
          ${u.is_banned ? 'Unban' : 'Ban'}
        </button>
        <button class="btn small" data-action="role" data-jid="${encodeURIComponent(u.jid)}" data-role="${u.role}">
          ${u.role === 'admin' ? 'Make User' : 'Make Admin'}
        </button>
      </td>
    </tr>`
    )
    .join('');
}

$('userSearch').addEventListener('input', renderUsers);
$('usersBody').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const jid = btn.dataset.jid;
  const action = btn.dataset.action;
  if (action === 'ban') {
    const currentlyBanned = btn.dataset.banned === '1';
    await api(`/api/users/${jid}`, {
      method: 'PATCH',
      body: JSON.stringify({ isBanned: !currentlyBanned }),
    });
  } else if (action === 'role') {
    const nextRole = btn.dataset.role === 'admin' ? 'user' : 'admin';
    await api(`/api/users/${jid}`, {
      method: 'PATCH',
      body: JSON.stringify({ role: nextRole }),
    });
  }
  const data = await api('/api/users');
  state.users = data.users || [];
  renderUsers();
  showToast('User updated');
});

function renderCommands() {
  const builtEl = $('builtinCmdList');
  builtEl.innerHTML = (state.commands.builtIn || [])
    .map(
      (c) => `
      <div class="cmd-row">
        <div class="cmd-meta">
          <strong>${escapeHtml(state.status?.config?.prefix || '!')}${escapeHtml(c.name)}</strong>
          <span class="muted">(${c.usage_count} uses)</span>
          <p>${escapeHtml(c.description)}</p>
        </div>
        <label>
          <input type="checkbox" data-builtin="${escapeHtml(c.name)}" ${c.enabled ? 'checked' : ''} />
        </label>
      </div>`
    )
    .join('');

  const customEl = $('customCmdList');
  const customs = state.commands.custom || [];
  customEl.innerHTML = customs.length
    ? customs
        .map(
          (c) => `
        <div class="cmd-row">
          <div class="cmd-meta">
            <strong>!${escapeHtml(c.trigger)}</strong>
            <p>${escapeHtml(c.response.slice(0, 80))}</p>
          </div>
          <button class="btn danger small" data-del-custom="${escapeHtml(c.trigger)}">Delete</button>
        </div>`
        )
        .join('')
    : '<p class="muted">No custom commands created yet.</p>';
}

$('builtinCmdList').addEventListener('change', async (e) => {
  const cb = e.target.closest('input[data-builtin]');
  if (!cb) return;
  await api(`/api/commands/builtin/${encodeURIComponent(cb.dataset.builtin)}`, {
    method: 'PATCH',
    body: JSON.stringify({ enabled: cb.checked }),
  });
  showToast('Command updated');
});

$('customCmdForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  await api('/api/commands/custom', {
    method: 'POST',
    body: JSON.stringify({
      trigger: $('cmdTrigger').value,
      response: $('cmdResponse').value,
    }),
  });
  $('cmdTrigger').value = '';
  $('cmdResponse').value = '';
  state.commands = await api('/api/commands');
  renderCommands();
  showToast('Custom command saved');
});

$('customCmdList').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-del-custom]');
  if (!btn) return;
  await api(`/api/commands/custom/${encodeURIComponent(btn.dataset.delCustom)}`, {
    method: 'DELETE',
  });
  state.commands = await api('/api/commands');
  renderCommands();
  showToast('Custom command deleted');
});

function populateSettingsForm() {
  const s = state.status;
  if (!s) return;
  const { config, personas } = s;

  $('cfgBotName').value = config.runtime.botName;
  $('cfgPrefix').value = config.runtime.prefix;
  $('cfgModel').value = config.aiSettings.model;
  $('cfgTemp').value = config.aiSettings.temperature;
  $('cfgHistory').value = config.aiSettings.maxHistoryTurns;
  $('cfgSystemExtra').value = config.aiSettings.systemPromptExtra || '';

  $('cfgPersona').innerHTML = (personas || [])
    .map((p) => `<option value="${escapeHtml(p.name)}">${escapeHtml(p.label)}</option>`)
    .join('');
  $('cfgPersona').value = config.aiSettings.defaultPersona;

  const toggles = $('featureToggles');
  toggles.innerHTML = Object.entries(config.features)
    .map(
      ([k, val]) => `
      <label class="toggle-item">
        <span>${escapeHtml(FEATURE_LABELS[k] || k)}</span>
        <input type="checkbox" data-feature="${escapeHtml(k)}" ${val ? 'checked' : ''} />
      </label>`
    )
    .join('');
}

$('settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const features = {};
  document.querySelectorAll('input[data-feature]').forEach((el) => {
    features[el.dataset.feature] = el.checked;
  });

  const payload = {
    runtime: {
      botName: $('cfgBotName').value,
      prefix: $('cfgPrefix').value,
    },
    aiSettings: {
      model: $('cfgModel').value,
      defaultPersona: $('cfgPersona').value,
      temperature: Number($('cfgTemp').value),
      maxHistoryTurns: Number($('cfgHistory').value),
      systemPromptExtra: $('cfgSystemExtra').value,
    },
    features,
  };

  const key = $('cfgGeminiKey').value.trim();
  if (key) payload.geminiApiKey = key;
  const pass = $('cfgDashPass').value.trim();
  if (pass) payload.newDashboardPassword = pass;

  await api('/api/settings', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  $('cfgGeminiKey').value = '';
  $('cfgDashPass').value = '';
  await refreshStatusAndLogs();
  showToast('Settings saved');
});

$('pairCodeForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await api('/api/whatsapp/pair-code', {
      method: 'POST',
      body: JSON.stringify({ phoneNumber: $('pairPhoneInput').value }),
    });
    $('pairCodeDisplay').textContent = `Pairing Code: ${res.code}`;
    $('pairCodeDisplay').classList.remove('hidden');
    showToast('Pairing code generated');
  } catch (err) {
    showToast(err.message);
  }
});

$('resetSessionBtn').addEventListener('click', async () => {
  if (!confirm('Disconnect current WhatsApp session and generate a fresh QR/pairing code?')) return;
  await api('/api/whatsapp/reset-session', { method: 'POST' });
  showToast('Session reset; awaiting QR...');
  await refreshStatusAndLogs();
});

$('restartBtn').addEventListener('click', async () => {
  await api('/api/bot/restart', { method: 'POST' });
  showToast('Restarting transport...');
});

function renderLogs() {
  const daily = state.status?.stats?.daily || [];
  const maxVal = Math.max(1, ...daily.map((d) => d.total));
  $('dailyChart').innerHTML = daily.length
    ? daily
        .map(
          (d) => `
      <div class="bar-col" title="${d.date}: ${d.total}">
        <div class="bar-fill" style="height:${Math.max(4, Math.round((d.total / maxVal) * 110))}px"></div>
        <span class="bar-label">${d.date.slice(5)}</span>
      </div>`
        )
        .join('')
    : '<p class="muted">No usage data yet.</p>';

  const filter = $('logLevelFilter').value;
  const filtered = state.logs.filter((l) => filter === 'all' || l.level === filter);
  $('logStream').innerHTML = filtered.length
    ? filtered
        .map(
          (l) => `
      <div class="log-line">
        <span class="muted">${l.timestamp.slice(11, 19)}</span>
        <span class="log-lvl ${escapeHtml(l.level)}">${escapeHtml(l.level.toUpperCase())}</span>
        <span>[${escapeHtml(l.module)}] ${escapeHtml(l.message)}</span>
      </div>`
        )
        .join('')
    : '<p class="muted">No logs matching filter.</p>';
}

$('logLevelFilter').addEventListener('change', renderLogs);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

checkAuth();
