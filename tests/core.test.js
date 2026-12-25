import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { GeminiEngine } from '../src/ai/gemini.js';
import { CommandRegistry } from '../src/commands/registry.js';
import { ConfigManager, loadBaseConfig } from '../src/config/index.js';
import { DashboardServer } from '../src/dashboard/server.js';
import { BotDatabase } from '../src/database/db.js';
import { AppLogger } from '../src/logging/logger.js';
import { DashboardAuth } from '../src/security/auth.js';
import { RateLimiter } from '../src/security/rateLimiter.js';
import { validatePublicHttpUrl } from '../src/utils/http.js';
import { evaluateMath, generateQrBuffer } from '../src/utils/webTools.js';

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'omnibot-test-'));
}

test('ConfigManager and BotDatabase persist settings, notes, todos, and reminders', async () => {
  const dir = createTempDir();
  try {
    const base = loadBaseConfig({
      DATA_DIR: path.join(dir, 'data'),
      AUTH_DIR: path.join(dir, 'auth'),
      LOGS_DIR: path.join(dir, 'logs'),
      SERVER_PORT: '4123',
      ADMIN_NUMBERS: '2348012345678',
    });
    assert.equal(base.port, 4123);
    assert.deepEqual(base.adminNumbers, ['2348012345678']);

    const db = await new BotDatabase(base.dbPath).init();
    const cfg = new ConfigManager(base, db);
    cfg.attachDb(db);
    cfg.updateFeatures({ autoAiDm: true });
    cfg.updateAiSettings({ defaultPersona: 'coder', temperature: 0.4 });

    const noteId = db.addNote('123@s.whatsapp.net', '', 'Remember API key');
    assert.ok(noteId >= 1);
    assert.equal(db.listNotes('123@s.whatsapp.net').length, 1);

    const todoId = db.addTodo('123@s.whatsapp.net', 'Deploy to Bot-Hosting');
    db.toggleTodo('123@s.whatsapp.net', todoId, true);
    assert.equal(db.listTodos('123@s.whatsapp.net')[0].done, 1);

    const pastIso = new Date(Date.now() - 5000).toISOString();
    const remId = db.addReminder({
      jid: '123@s.whatsapp.net',
      chatJid: '123@s.whatsapp.net',
      message: 'Check server',
      remindAt: pastIso,
    });
    assert.equal(db.getDueReminders().length, 1);
    db.markReminderSent(remId);
    assert.equal(db.getDueReminders().length, 0);

    db.close();

    // Reload from disk and verify persistence
    const db2 = await new BotDatabase(base.dbPath).init();
    const cfg2 = new ConfigManager(base, db2);
    cfg2.attachDb(db2);
    assert.equal(cfg2.features.autoAiDm, true);
    assert.equal(cfg2.aiSettings.defaultPersona, 'coder');
    assert.equal(cfg2.aiSettings.temperature, 0.4);
    db2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DashboardAuth handles ephemeral tokens, scrypt passwords, and HMAC sessions', async () => {
  const dir = createTempDir();
  try {
    const db = await new BotDatabase(path.join(dir, 'test.db')).init();
    const auth = new DashboardAuth({ envPassword: '', db });
    auth.attachDb(db);

    const bootToken = auth.getBootTokenIfEphemeral();
    assert.ok(bootToken && bootToken.length >= 16);
    assert.equal(auth.verifyCredential(bootToken), true);
    assert.equal(auth.verifyCredential('wrong-token'), false);

    const session = auth.createSessionToken();
    assert.equal(auth.verifySessionToken(session), true);
    assert.equal(auth.verifySessionToken(`${session}tamper`), false);

    auth.setPassword('SuperSecurePass123!');
    assert.equal(auth.getBootTokenIfEphemeral(), null);
    assert.equal(auth.verifyCredential('SuperSecurePass123!'), true);
    assert.equal(auth.verifyCredential(bootToken), false);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('RateLimiter and utility functions validate bounds and SSRF rules', async () => {
  const limiter = new RateLimiter({ maxRequests: 2, windowMs: 10_000 });
  assert.equal(limiter.check('u1').allowed, true);
  assert.equal(limiter.check('u1').allowed, true);
  assert.equal(limiter.check('u1').allowed, false);

  assert.throws(() => validatePublicHttpUrl('http://127.0.0.1:8080/admin'));
  assert.throws(() => validatePublicHttpUrl('http://169.254.169.254/latest/meta-data'));
  assert.throws(() => validatePublicHttpUrl('http://localhost:3000'));
  assert.equal(validatePublicHttpUrl('https://example.com/article'), 'https://example.com/article');

  assert.equal(evaluateMath('sqrt(144) + 8'), '20');
  const qrBuf = await generateQrBuffer('https://bot-hosting.net');
  assert.equal(qrBuf[0], 0x89);
  assert.equal(qrBuf[1], 0x50);
  assert.equal(qrBuf[2], 0x4e);
  assert.equal(qrBuf[3], 0x47);
});

test('CommandRegistry executes built-in, productivity, custom, and admin commands', async () => {
  const dir = createTempDir();
  try {
    const base = loadBaseConfig({
      DATA_DIR: path.join(dir, 'data'),
      AUTH_DIR: path.join(dir, 'auth'),
      LOGS_DIR: path.join(dir, 'logs'),
      ADMIN_NUMBERS: '1111111111',
    });
    const logger = new AppLogger({ logsDir: base.logsDir, level: 'silent' });
    const db = await new BotDatabase(base.dbPath).init();
    const configManager = new ConfigManager(base, db);
    configManager.attachDb(db);
    const rateLimiter = new RateLimiter({ maxRequests: 50, windowMs: 60_000 });
    const gemini = new GeminiEngine({ configManager, logger });

    const registry = new CommandRegistry({
      db,
      configManager,
      logger,
      rateLimiter,
      gemini,
      transport: { getStatus: () => ({ state: 'connected' }) },
    });

    const replies = [];
    const makeCtx = (text, phone = '2222222222', extra = {}) => ({
      senderJid: `${phone}@s.whatsapp.net`,
      senderPhone: phone,
      senderName: 'Tester',
      chatJid: extra.chatJid || `${phone}@s.whatsapp.net`,
      isGroup: Boolean(extra.isGroup),
      isFromMe: false,
      text,
      quotedText: '',
      media: null,
      replyText: async (t) => replies.push({ type: 'text', text: t }),
      replyImage: async (b, c) => replies.push({ type: 'image', size: b.length, caption: c }),
      replyAudio: async (b) => replies.push({ type: 'audio', size: b.length }),
    });

    await registry.handleMessage(makeCtx('!ping'));
    assert.match(replies.at(-1).text, /is online/i);

    await registry.handleMessage(makeCtx('!calc 15 * 4'));
    assert.match(replies.at(-1).text, /\*60\*/);

    await registry.handleMessage(makeCtx('!qr https://example.com'));
    assert.equal(replies.at(-1).type, 'image');
    assert.ok(replies.at(-1).size > 100);

    await registry.handleMessage(makeCtx('!note add Buy groceries'));
    await registry.handleMessage(makeCtx('!note list'));
    assert.match(replies.at(-1).text, /Buy groceries/);

    await registry.handleMessage(makeCtx('!cmd add hello | Hi {user}!'));
    await registry.handleMessage(makeCtx('!hello'));
    assert.equal(replies.at(-1).text, 'Hi Tester!');

    // Non-admin cannot ban
    await registry.handleMessage(makeCtx('!ban 3333333333', '2222222222'));
    assert.match(replies.at(-1).text, /admin permissions/i);

    // Admin can ban
    await registry.handleMessage(makeCtx('!ban 3333333333', '1111111111'));
    assert.match(replies.at(-1).text, /banned/i);

    // Banned user receives no reply
    const countBefore = replies.length;
    await registry.handleMessage(makeCtx('!ping', '3333333333'));
    assert.equal(replies.length, countBefore);

    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('DashboardServer serves health, enforces auth, and updates settings over HTTP', async () => {
  const dir = createTempDir();
  try {
    const base = loadBaseConfig({
      DATA_DIR: path.join(dir, 'data'),
      AUTH_DIR: path.join(dir, 'auth'),
      LOGS_DIR: path.join(dir, 'logs'),
      PORT: '0',
      HOST: '127.0.0.1',
    });
    const logger = new AppLogger({ logsDir: base.logsDir, level: 'silent' });
    const db = await new BotDatabase(base.dbPath).init();
    const configManager = new ConfigManager(base, db);
    configManager.attachDb(db);
    const auth = new DashboardAuth({ envPassword: '', db });
    auth.attachDb(db);
    const rateLimiter = new RateLimiter();
    const gemini = new GeminiEngine({ configManager, logger });
    new CommandRegistry({ db, configManager, logger, rateLimiter, gemini });

    const server = new DashboardServer({
      configManager,
      auth,
      db,
      logger,
      rateLimiter,
      getTransport: () => ({ getStatus: () => ({ mode: 'baileys', state: 'qr' }) }),
    });
    await server.start();
    const port = server.server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const healthRes = await fetch(`${baseUrl}/health`);
      assert.equal(healthRes.status, 200);
      const health = await healthRes.json();
      assert.equal(health.ok, true);
      assert.equal(health.whatsappState, 'qr');

      const unauthRes = await fetch(`${baseUrl}/api/status`);
      assert.equal(unauthRes.status, 401);

      const bootToken = auth.getBootTokenIfEphemeral();
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: bootToken }),
      });
      assert.equal(loginRes.status, 200);
      const { session } = await loginRes.json();
      assert.ok(session);

      const statusRes = await fetch(`${baseUrl}/api/status`, {
        headers: { Authorization: `Bearer ${session}` },
      });
      assert.equal(statusRes.status, 200);
      const statusData = await statusRes.json();
      assert.equal(statusData.config.botName, 'OMNIBOT');

      const updateRes = await fetch(`${baseUrl}/api/settings`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${session}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          runtime: { botName: 'OMNIBOT-PROD' },
          features: { autoAiDm: true },
        }),
      });
      assert.equal(updateRes.status, 200);
      const updated = await updateRes.json();
      assert.equal(updated.config.botName, 'OMNIBOT-PROD');
      assert.equal(updated.config.features.autoAiDm, true);
    } finally {
      await server.stop();
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
