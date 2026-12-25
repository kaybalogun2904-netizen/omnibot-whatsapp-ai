import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ quiet: true });

function parseBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return String(value).trim().toLowerCase() === 'true';
}

function parseIntSafe(value, fallback, min = 0) {
  const num = Number.parseInt(value, 10);
  if (!Number.isFinite(num) || num < min) return fallback;
  return num;
}

function parseAdminNumbers(raw) {
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map((s) => s.replace(/[^\d]/g, '').trim())
    .filter(Boolean);
}

export function loadBaseConfig(env = process.env) {
  const dataDir = path.resolve(env.DATA_DIR || './data');
  const authDir = path.resolve(env.AUTH_DIR || './auth_info');
  const logsDir = path.resolve(env.LOGS_DIR || './logs');

  for (const dir of [dataDir, authDir, logsDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const port = parseIntSafe(env.SERVER_PORT || env.PORT, 3000, 1);

  return {
    botName: env.BOT_NAME?.trim() || 'OMNIBOT',
    prefix: env.COMMAND_PREFIX?.trim() || '!',
    whatsappMode: (env.WHATSAPP_MODE || 'baileys').trim().toLowerCase(),
    adminNumbers: parseAdminNumbers(env.ADMIN_NUMBERS),
    pairingPhoneNumber: (env.PAIRING_PHONE_NUMBER || '').replace(/[^\d]/g, ''),

    geminiApiKey: (env.GEMINI_API_KEY || '').trim(),
    geminiModel: (env.GEMINI_MODEL || 'gemini-2.5-flash').trim(),
    geminiImageModel: (env.GEMINI_IMAGE_MODEL || 'imagen-3.0-generate-002').trim(),
    defaultPersona: (env.DEFAULT_PERSONA || 'assistant').trim().toLowerCase(),
    maxHistoryTurns: parseIntSafe(env.MAX_HISTORY_TURNS, 12, 2),

    port,
    host: (env.HOST || '0.0.0.0').trim(),
    dashboardEnabled: parseBool(env.DASHBOARD_ENABLED, true),
    dashboardPassword: env.DASHBOARD_PASSWORD || '',

    cloudToken: (env.WHATSAPP_CLOUD_TOKEN || '').trim(),
    cloudPhoneId: (env.WHATSAPP_CLOUD_PHONE_ID || '').trim(),
    cloudVerifyToken: (env.WHATSAPP_CLOUD_VERIFY_TOKEN || '').trim(),

    dataDir,
    authDir,
    logsDir,
    dbPath: path.join(dataDir, 'omnibot.db'),
    logLevel: (env.LOG_LEVEL || 'info').trim().toLowerCase(),

    rateLimitMax: parseIntSafe(env.RATE_LIMIT_MAX, 20, 1),
    rateLimitWindowMs: parseIntSafe(env.RATE_LIMIT_WINDOW_MS, 60_000, 1000),
    maxReconnectDelayMs: parseIntSafe(env.MAX_RECONNECT_DELAY_MS, 60_000, 5000),
    respondToSelf: parseBool(env.RESPOND_TO_SELF, false),
    autoAiDm: parseBool(env.AUTO_AI_DM, false),
  };
}

export class ConfigManager {
  constructor(baseConfig, db = null) {
    this.base = baseConfig;
    this.db = db;
    this.features = {
      ai: true,
      webSearch: true,
      imageGen: true,
      imageAnalysis: true,
      pdfAnalysis: true,
      voiceTranscription: true,
      tts: true,
      weather: true,
      news: true,
      currency: true,
      calc: true,
      qr: true,
      urlSummary: true,
      reminders: true,
      notes: true,
      todos: true,
      groupAssistant: true,
      customCommands: true,
      autoAiDm: baseConfig.autoAiDm,
      respondToSelf: baseConfig.respondToSelf,
    };
    this.aiSettings = {
      model: baseConfig.geminiModel,
      imageModel: baseConfig.geminiImageModel,
      defaultPersona: baseConfig.defaultPersona,
      maxHistoryTurns: baseConfig.maxHistoryTurns,
      temperature: 0.7,
      systemPromptExtra: '',
    };
    this.runtime = {
      botName: baseConfig.botName,
      prefix: baseConfig.prefix,
      rateLimitMax: baseConfig.rateLimitMax,
      rateLimitWindowMs: baseConfig.rateLimitWindowMs,
    };
  }

  attachDb(db) {
    this.db = db;
    const savedFeatures = db.getSetting('features');
    if (savedFeatures && typeof savedFeatures === 'object') {
      this.features = { ...this.features, ...savedFeatures };
    }
    const savedAi = db.getSetting('ai_settings');
    if (savedAi && typeof savedAi === 'object') {
      this.aiSettings = { ...this.aiSettings, ...savedAi };
    }
    const savedRuntime = db.getSetting('runtime_settings');
    if (savedRuntime && typeof savedRuntime === 'object') {
      this.runtime = { ...this.runtime, ...savedRuntime };
    }
    const savedKey = db.getSetting('gemini_api_key');
    if (typeof savedKey === 'string' && savedKey.trim() && !this.base.geminiApiKey) {
      this.base.geminiApiKey = savedKey.trim();
    }
  }

  updateFeatures(patch) {
    for (const [k, v] of Object.entries(patch || {})) {
      if (k in this.features) {
        this.features[k] = Boolean(v);
      }
    }
    this.db?.setSetting('features', this.features);
    return this.features;
  }

  updateAiSettings(patch) {
    if (!patch || typeof patch !== 'object') return this.aiSettings;
    if (typeof patch.model === 'string' && patch.model.trim()) {
      this.aiSettings.model = patch.model.trim();
    }
    if (typeof patch.imageModel === 'string' && patch.imageModel.trim()) {
      this.aiSettings.imageModel = patch.imageModel.trim();
    }
    if (typeof patch.defaultPersona === 'string' && patch.defaultPersona.trim()) {
      this.aiSettings.defaultPersona = patch.defaultPersona.trim().toLowerCase();
    }
    if (patch.maxHistoryTurns !== undefined) {
      this.aiSettings.maxHistoryTurns = parseIntSafe(patch.maxHistoryTurns, this.aiSettings.maxHistoryTurns, 2);
    }
    if (patch.temperature !== undefined) {
      const t = Number(patch.temperature);
      if (Number.isFinite(t) && t >= 0 && t <= 2) {
        this.aiSettings.temperature = t;
      }
    }
    if (typeof patch.systemPromptExtra === 'string') {
      this.aiSettings.systemPromptExtra = patch.systemPromptExtra.slice(0, 2000);
    }
    this.db?.setSetting('ai_settings', this.aiSettings);
    return this.aiSettings;
  }

  updateRuntime(patch) {
    if (!patch || typeof patch !== 'object') return this.runtime;
    if (typeof patch.botName === 'string' && patch.botName.trim()) {
      this.runtime.botName = patch.botName.trim().slice(0, 40);
    }
    if (typeof patch.prefix === 'string' && patch.prefix.trim()) {
      this.runtime.prefix = patch.prefix.trim().slice(0, 3);
    }
    if (patch.rateLimitMax !== undefined) {
      this.runtime.rateLimitMax = parseIntSafe(patch.rateLimitMax, this.runtime.rateLimitMax, 1);
    }
    if (patch.rateLimitWindowMs !== undefined) {
      this.runtime.rateLimitWindowMs = parseIntSafe(patch.rateLimitWindowMs, this.runtime.rateLimitWindowMs, 1000);
    }
    this.db?.setSetting('runtime_settings', this.runtime);
    return this.runtime;
  }

  setGeminiApiKey(apiKey) {
    const clean = String(apiKey || '').trim();
    this.base.geminiApiKey = clean;
    this.db?.setSetting('gemini_api_key', clean);
  }

  getPublicSnapshot() {
    return {
      botName: this.runtime.botName,
      prefix: this.runtime.prefix,
      whatsappMode: this.base.whatsappMode,
      geminiConfigured: Boolean(this.base.geminiApiKey),
      features: { ...this.features },
      aiSettings: { ...this.aiSettings },
      runtime: { ...this.runtime },
    };
  }
}
