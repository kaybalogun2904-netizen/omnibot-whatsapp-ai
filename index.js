import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GeminiEngine } from './src/ai/gemini.js';
import { Scheduler } from './src/automation/scheduler.js';
import { CommandRegistry } from './src/commands/registry.js';
import { ConfigManager, loadBaseConfig } from './src/config/index.js';
import { DashboardServer } from './src/dashboard/server.js';
import { BotDatabase } from './src/database/db.js';
import { AppLogger } from './src/logging/logger.js';
import { DashboardAuth } from './src/security/auth.js';
import { RateLimiter } from './src/security/rateLimiter.js';
import { BaileysTransport } from './src/whatsapp/client.js';
import { WhatsAppCloudAdapter } from './src/whatsapp/cloudAdapter.js';

export async function startOmnibot() {
  const baseConfig = loadBaseConfig(process.env);
  const logger = new AppLogger({
    logsDir: baseConfig.logsDir,
    level: baseConfig.logLevel,
  });

  logger.info('core', `Starting ${baseConfig.botName} (Node ${process.version}, mode=${baseConfig.whatsappMode})`);

  const db = await new BotDatabase(baseConfig.dbPath).init();
  const configManager = new ConfigManager(baseConfig, db);
  configManager.attachDb(db);

  const auth = new DashboardAuth({
    envPassword: baseConfig.dashboardPassword,
    db,
  });
  auth.attachDb(db);

  const rateLimiter = new RateLimiter({
    maxRequests: configManager.runtime.rateLimitMax,
    windowMs: configManager.runtime.rateLimitWindowMs,
  });

  const gemini = new GeminiEngine({ configManager, logger });
  if (!gemini.isConfigured()) {
    logger.warn(
      'core',
      'GEMINI_API_KEY is not set yet. AI commands will prompt to add it in .env, host env vars, or Dashboard.'
    );
  }

  let transport = null;
  let cloudAdapter = null;

  const services = {
    db,
    configManager,
    logger,
    rateLimiter,
    gemini,
    get transport() {
      return transport;
    },
  };

  const registry = new CommandRegistry(services);

  const handleIncoming = async (ctx) => {
    await registry.handleMessage(ctx);
  };

  if (baseConfig.whatsappMode === 'cloud') {
    cloudAdapter = new WhatsAppCloudAdapter({
      configManager,
      logger,
      onMessage: handleIncoming,
    });
    transport = cloudAdapter;
  } else {
    transport = new BaileysTransport({
      configManager,
      logger,
      db,
      onMessage: handleIncoming,
    });
  }

  const scheduler = new Scheduler({
    db,
    rateLimiter,
    logger,
    getTransport: () => transport,
  });

  let dashboard = null;
  if (baseConfig.dashboardEnabled) {
    dashboard = new DashboardServer({
      configManager,
      auth,
      db,
      logger,
      rateLimiter,
      getTransport: () => transport,
      cloudAdapter,
      onRestartBot: async () => {
        logger.info('core', 'Restarting WhatsApp transport...');
        await transport.stop();
        await transport.start();
      },
    });
    await dashboard.start();

    const bootToken = auth.getBootTokenIfEphemeral();
    if (bootToken) {
      logger.warn(
        'security',
        `DASHBOARD_PASSWORD not set. Temporary console access token for this session: ${bootToken}`
      );
    }
  }

  await transport.start();
  scheduler.start();

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('core', `Received ${signal}. Shutting down gracefully...`);
    try {
      scheduler.stop();
      await transport.stop();
      if (dashboard) await dashboard.stop();
      db.close();
      logger.info('core', 'Shutdown complete.');
      process.exit(0);
    } catch (err) {
      logger.error('core', `Error during shutdown: ${err.message}`);
      process.exit(1);
    }
  };

  return {
    baseConfig,
    configManager,
    db,
    logger,
    auth,
    rateLimiter,
    gemini,
    registry,
    transport,
    scheduler,
    dashboard,
    shutdown,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  let app = null;

  process.on('SIGINT', () => app?.shutdown('SIGINT') ?? process.exit(0));
  process.on('SIGTERM', () => app?.shutdown('SIGTERM') ?? process.exit(0));

  process.on('unhandledRejection', (reason) => {
    const msg = reason instanceof Error ? reason.stack || reason.message : String(reason);
    if (app?.logger) {
      app.logger.error('process', `Unhandled rejection: ${msg}`);
    } else {
      console.error('[OMNIBOT] Unhandled rejection:', msg);
    }
  });

  process.on('uncaughtException', (err) => {
    if (app?.logger) {
      app.logger.error('process', `Uncaught exception: ${err.stack || err.message}`);
    } else {
      console.error('[OMNIBOT] Uncaught exception:', err);
    }
  });

  startOmnibot()
    .then((instance) => {
      app = instance;
    })
    .catch((err) => {
      console.error('[OMNIBOT] Fatal startup failure:', err);
      process.exit(1);
    });
}
