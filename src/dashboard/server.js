import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { listPersonas } from '../ai/personalities.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

export class DashboardServer {
  constructor({ configManager, auth, db, logger, rateLimiter, getTransport, onRestartBot, cloudAdapter }) {
    this.configManager = configManager;
    this.auth = auth;
    this.db = db;
    this.logger = logger;
    this.rateLimiter = rateLimiter;
    this.getTransport = getTransport;
    this.onRestartBot = onRestartBot;
    this.cloudAdapter = cloudAdapter;
    this.server = null;
    this.app = this.#buildApp();
  }

  #buildApp() {
    const app = express();
    app.disable('x-powered-by');
    app.use(express.json({ limit: '1mb' }));

    // Public health check for Bot-Hosting.net / uptime monitors
    app.get('/health', (_req, res) => {
      const transportStatus = this.getTransport()?.getStatus?.() || { state: 'unknown' };
      res.json({
        ok: true,
        uptimeSec: Math.floor(process.uptime()),
        whatsappState: transportStatus.state,
        memoryMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      });
    });

    // Official WhatsApp Cloud API webhook endpoints (if WHATSAPP_MODE=cloud)
    app.get('/webhook/whatsapp', (req, res) => {
      if (!this.cloudAdapter) return res.status(404).send('Cloud adapter inactive');
      const result = this.cloudAdapter.verifyWebhook(req.query);
      if (result.ok) return res.status(200).send(result.challenge);
      return res.sendStatus(403);
    });

    app.post('/webhook/whatsapp', async (req, res) => {
      res.sendStatus(200);
      if (this.cloudAdapter) {
        try {
          await this.cloudAdapter.handleWebhook(req.body);
        } catch (err) {
          this.logger.error('dashboard', `Cloud webhook error: ${err.message}`);
        }
      }
    });

    // Auth endpoints
    app.get('/api/auth/status', (req, res) => {
      res.json({
        authenticated: this.auth.isAuthorized(req),
        passwordConfigured: this.auth.hasConfiguredPassword(),
      });
    });

    app.post('/api/auth/login', (req, res) => {
      const token = String(req.body?.token || '');
      if (!this.auth.verifyCredential(token)) {
        return res.status(401).json({ error: 'Invalid password or access token.' });
      }
      const session = this.auth.createSessionToken();
      res.setHeader(
        'Set-Cookie',
        `omnibot_session=${encodeURIComponent(session)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=86400`
      );
      return res.json({ ok: true, session });
    });

    app.post('/api/auth/logout', (_req, res) => {
      res.setHeader('Set-Cookie', 'omnibot_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
      res.json({ ok: true });
    });

    // Protected API middleware
    app.use('/api', (req, res, next) => {
      if (!this.auth.isAuthorized(req)) {
        return res.status(401).json({ error: 'Unauthorized' });
      }
      return next();
    });

    // Status & Overview
    app.get('/api/status', (_req, res) => {
      const transport = this.getTransport();
      const mem = process.memoryUsage();
      res.json({
        uptimeSec: Math.floor(process.uptime()),
        nodeVersion: process.version,
        platform: process.platform,
        memory: {
          rssMb: Math.round(mem.rss / 1024 / 1024),
          heapUsedMb: Math.round(mem.heapUsed / 1024 / 1024),
        },
        whatsapp: transport?.getStatus?.() || { state: 'unknown' },
        config: this.configManager.getPublicSnapshot(),
        personas: listPersonas(),
        stats: this.db.getStatsSummary(),
      });
    });

    // WhatsApp pairing & session controls
    app.post('/api/whatsapp/pair-code', async (req, res) => {
      const transport = this.getTransport();
      if (!transport?.requestPairingCode) {
        return res.status(400).json({ error: 'Pairing code is only supported in Baileys mode.' });
      }
      try {
        const code = await transport.requestPairingCode(req.body?.phoneNumber);
        return res.json({ ok: true, code });
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
    });

    app.post('/api/whatsapp/reset-session', async (_req, res) => {
      const transport = this.getTransport();
      if (!transport?.resetSessionAndRestart) {
        return res.status(400).json({ error: 'Session reset not applicable in current mode.' });
      }
      try {
        await transport.resetSessionAndRestart();
        return res.json({ ok: true });
      } catch (err) {
        return res.status(500).json({ error: err.message });
      }
    });

    app.post('/api/bot/restart', async (_req, res) => {
      res.json({ ok: true, message: 'Restarting WhatsApp transport...' });
      setTimeout(() => {
        this.onRestartBot?.().catch((err) => {
          this.logger.error('dashboard', `Restart error: ${err.message}`);
        });
      }, 250);
    });

    // Settings (AI, Features, Runtime, API Key, Dashboard Password)
    app.put('/api/settings', (req, res) => {
      const { features, aiSettings, runtime, geminiApiKey, newDashboardPassword } = req.body || {};
      if (features) this.configManager.updateFeatures(features);
      if (aiSettings) this.configManager.updateAiSettings(aiSettings);
      if (runtime) {
        this.configManager.updateRuntime(runtime);
        this.rateLimiter.updateLimits({
          maxRequests: this.configManager.runtime.rateLimitMax,
          windowMs: this.configManager.runtime.rateLimitWindowMs,
        });
      }
      if (typeof geminiApiKey === 'string' && geminiApiKey.trim()) {
        this.configManager.setGeminiApiKey(geminiApiKey);
      }
      if (typeof newDashboardPassword === 'string' && newDashboardPassword.trim()) {
        try {
          this.auth.setPassword(newDashboardPassword);
        } catch (err) {
          return res.status(400).json({ error: err.message });
        }
      }
      this.db.logActivity('info', 'settings', 'Updated configuration via dashboard');
      return res.json({ ok: true, config: this.configManager.getPublicSnapshot() });
    });

    // Users management
    app.get('/api/users', (_req, res) => {
      res.json({ users: this.db.listUsers(200) });
    });

    app.patch('/api/users/:jid', (req, res) => {
      const jid = decodeURIComponent(req.params.jid);
      const { isBanned, role, persona } = req.body || {};
      if (isBanned !== undefined) this.db.setUserBan(jid, Boolean(isBanned));
      if (role === 'admin' || role === 'user') this.db.setUserRole(jid, role);
      if (typeof persona === 'string') this.db.setUserPersona(jid, persona);
      return res.json({ ok: true, user: this.db.getUser(jid) });
    });

    // Commands management
    app.get('/api/commands', (_req, res) => {
      res.json({
        builtIn: this.db.listCommandConfigs(),
        custom: this.db.listCustomCommands(),
      });
    });

    app.patch('/api/commands/builtin/:name', (req, res) => {
      const { enabled, adminOnly } = req.body || {};
      this.db.updateCommandConfig(req.params.name, { enabled, adminOnly });
      return res.json({ ok: true });
    });

    app.post('/api/commands/custom', (req, res) => {
      const { trigger, response, description } = req.body || {};
      if (!trigger || !response) {
        return res.status(400).json({ error: 'Trigger and response are required.' });
      }
      this.db.upsertCustomCommand({
        trigger: String(trigger).replace(/^!/, '').trim(),
        response: String(response),
        description: String(description || ''),
        createdBy: 'dashboard',
      });
      return res.json({ ok: true });
    });

    app.patch('/api/commands/custom/:trigger', (req, res) => {
      this.db.toggleCustomCommand(req.params.trigger, Boolean(req.body?.enabled));
      return res.json({ ok: true });
    });

    app.delete('/api/commands/custom/:trigger', (req, res) => {
      this.db.deleteCustomCommand(req.params.trigger);
      return res.json({ ok: true });
    });

    // Logs & Stats
    app.get('/api/logs', (req, res) => {
      const limit = Number(req.query.limit) || 100;
      res.json({
        runtimeLogs: this.logger.getRecent(limit),
        activityLogs: this.db.getActivityLogs(limit),
      });
    });

    // Static dashboard assets
    app.use(express.static(PUBLIC_DIR));
    app.use((req, res, next) => {
      if (req.path.startsWith('/api/') || req.path === '/health') return next();
      return res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
    });

    return app;
  }

  async start() {
    const { port, host } = this.configManager.base;
    await new Promise((resolve, reject) => {
      this.server = this.app.listen(port, host, () => {
        this.logger.info('dashboard', `Web dashboard listening on http://${host}:${port}`);
        resolve();
      });
      this.server.on('error', reject);
    });
  }

  async stop() {
    if (!this.server) return;
    await new Promise((resolve) => {
      this.server.close(() => resolve());
    });
    this.server = null;
  }
}
