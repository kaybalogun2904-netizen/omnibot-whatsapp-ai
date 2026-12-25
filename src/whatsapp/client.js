import fs from 'node:fs';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import QRCode from 'qrcode';

export class BaileysTransport {
  constructor({ configManager, logger, db, onMessage }) {
    this.configManager = configManager;
    this.logger = logger;
    this.db = db;
    this.onMessage = onMessage;

    this.sock = null;
    this.state = 'disconnected'; // disconnected | connecting | qr | pairing | connected | logged_out
    this.qrString = null;
    this.qrDataUrl = null;
    this.pairingCode = null;
    this.lastError = null;
    this.connectedUser = null;
    this.reconnectAttempt = 0;
    this.reconnectTimer = null;
    this.stopping = false;
  }

  getStatus() {
    return {
      mode: 'baileys',
      state: this.state,
      qrDataUrl: this.qrDataUrl,
      pairingCode: this.pairingCode,
      connectedUser: this.connectedUser,
      lastError: this.lastError,
      reconnectAttempt: this.reconnectAttempt,
    };
  }

  async start() {
    this.stopping = false;
    await this.#connect();
  }

  async stop() {
    this.stopping = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.sock) {
      try {
        this.sock.ev.removeAllListeners();
        this.sock.end(new Error('Graceful shutdown'));
      } catch {
        // Ignore socket close error
      }
      this.sock = null;
    }
    this.state = 'disconnected';
  }

  async resetSessionAndRestart() {
    await this.stop();
    const authDir = this.configManager.base.authDir;
    if (fs.existsSync(authDir)) {
      fs.rmSync(authDir, { recursive: true, force: true });
    }
    fs.mkdirSync(authDir, { recursive: true });
    this.qrString = null;
    this.qrDataUrl = null;
    this.pairingCode = null;
    this.connectedUser = null;
    this.lastError = null;
    this.reconnectAttempt = 0;
    await this.start();
  }

  async requestPairingCode(phoneNumber) {
    const clean = String(phoneNumber || '').replace(/[^\d]/g, '');
    if (!clean || clean.length < 7) {
      throw new Error('Provide a valid phone number with country code (digits only, e.g. 2348012345678).');
    }
    if (!this.sock) {
      throw new Error('WhatsApp socket is not initialized yet.');
    }
    const code = await this.sock.requestPairingCode(clean);
    this.pairingCode = code;
    this.state = 'pairing';
    this.logger.info('whatsapp', `Pairing code generated for ${clean}: ${code}`);
    return code;
  }

  async #connect() {
    if (this.stopping) return;
    const authDir = this.configManager.base.authDir;
    fs.mkdirSync(authDir, { recursive: true });

    this.state = 'connecting';
    this.lastError = null;

    let version;
    try {
      const latest = await fetchLatestBaileysVersion();
      version = latest.version;
    } catch {
      version = undefined;
    }

    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    const sock = makeWASocket({
      version,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, this.logger.baileysLogger),
      },
      logger: this.logger.baileysLogger,
      browser: Browsers.ubuntu('OMNIBOT'),
      printQRInTerminal: false,
      markOnlineOnConnect: false,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
    });

    this.sock = sock;

    // Auto-request pairing code if configured in env and not yet registered
    const autoPairPhone = this.configManager.base.pairingPhoneNumber;
    if (autoPairPhone && !state.creds.registered) {
      setTimeout(() => {
        if (!this.stopping && this.sock === sock && !state.creds.registered) {
          this.requestPairingCode(autoPairPhone).catch((err) => {
            this.logger.warn('whatsapp', `Auto pairing code request failed: ${err.message}`);
          });
        }
      }, 2500);
    }

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      if (this.sock !== sock) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        this.qrString = qr;
        this.state = 'qr';
        try {
          this.qrDataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 2 });
          const termQr = await QRCode.toString(qr, { type: 'terminal', small: true });
          process.stdout.write(`\n[OMNIBOT] Scan this WhatsApp QR code (or open the Web Dashboard):\n${termQr}\n`);
        } catch (err) {
          this.logger.warn('whatsapp', `QR render warning: ${err.message}`);
        }
      }

      if (connection === 'open') {
        this.state = 'connected';
        this.qrString = null;
        this.qrDataUrl = null;
        this.pairingCode = null;
        this.reconnectAttempt = 0;
        this.lastError = null;
        this.connectedUser = {
          id: jidNormalizedUser(sock.user?.id || ''),
          name: sock.user?.name || '',
        };
        this.logger.info('whatsapp', `Connected to WhatsApp as ${this.connectedUser.id}`);
        this.db.logActivity('info', 'whatsapp', `Connected as ${this.connectedUser.id}`);
      }

      if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const reason = lastDisconnect?.error?.message || `Code ${statusCode || 'unknown'}`;
        this.lastError = reason;

        if (this.stopping) {
          this.state = 'disconnected';
          return;
        }

        if (statusCode === DisconnectReason.loggedOut) {
          this.state = 'logged_out';
          this.connectedUser = null;
          this.logger.warn('whatsapp', 'Session logged out. Reset session from dashboard to pair again.');
          this.db.logActivity('warn', 'whatsapp', 'Session logged out; awaiting re-pair');
          return;
        }

        this.state = 'disconnected';
        this.reconnectAttempt += 1;
        const maxDelay = this.configManager.base.maxReconnectDelayMs;
        const delayMs = Math.min(maxDelay, 2000 * 2 ** Math.min(this.reconnectAttempt - 1, 5));
        this.logger.warn('whatsapp', `Connection closed (${reason}). Reconnecting in ${Math.round(delayMs / 1000)}s...`);
        this.reconnectTimer = setTimeout(() => {
          this.#connect().catch((err) => {
            this.logger.error('whatsapp', `Reconnect failed: ${err.message}`);
          });
        }, delayMs);
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify' || !Array.isArray(messages)) return;
      for (const msg of messages) {
        try {
          await this.#dispatchIncoming(sock, msg);
        } catch (err) {
          this.logger.error('whatsapp', `Message dispatch error: ${err.message}`);
        }
      }
    });

    sock.ev.on('group-participants.update', async (event) => {
      if (!this.configManager.features.groupAssistant) return;
      if (event.action !== 'add' || !event.participants?.length) return;
      const gs = this.db.getGroupSettings(event.id);
      if (!gs.welcome_enabled) return;

      try {
        const mentions = event.participants;
        const tagList = mentions.map((j) => `@${j.split('@')[0]}`).join(', ');
        const text = (gs.welcome_text || 'Welcome, @user!').replace(/@user/gi, tagList);
        await this.sendText(event.id, text, { mentions });
      } catch (err) {
        this.logger.warn('whatsapp', `Welcome message error: ${err.message}`);
      }
    });
  }

  async #dispatchIncoming(sock, msg) {
    if (!msg?.message) return;
    const chatJid = msg.key?.remoteJid;
    if (!chatJid || chatJid === 'status@broadcast') return;

    const isGroup = chatJid.endsWith('@g.us');
    const isFromMe = Boolean(msg.key?.fromMe);
    const rawSender = isGroup ? msg.key?.participant || chatJid : chatJid;
    const senderJid = jidNormalizedUser(rawSender);
    const senderPhone = senderJid.split('@')[0].replace(/[^\d]/g, '');
    const senderName = msg.pushName || senderPhone;

    const unwrapped = unwrapMessage(msg.message);
    if (!unwrapped) return;

    const text = extractMessageText(unwrapped);
    const contextInfo = extractContextInfo(unwrapped);
    const quotedMessage = contextInfo?.quotedMessage ? unwrapMessage(contextInfo.quotedMessage) : null;
    const quotedText = quotedMessage ? extractMessageText(quotedMessage) : '';

    // Inspect media on the message itself or quoted message
    const mediaSource = detectMedia(unwrapped) ? { wrapper: msg, inner: unwrapped } : quotedMessage && detectMedia(quotedMessage) ? { wrapper: { key: msg.key, message: quotedMessage }, inner: quotedMessage } : null;

    let media = null;
    if (mediaSource) {
      const info = detectMedia(mediaSource.inner);
      media = {
        ...info,
        download: () =>
          downloadMediaMessage(
            mediaSource.wrapper,
            'buffer',
            {},
            {
              logger: this.logger.baileysLogger,
              reuploadRequest: sock.updateMediaMessage,
            }
          ),
      };
    }

    const ctx = {
      senderJid,
      senderPhone,
      senderName,
      chatJid,
      isGroup,
      isFromMe,
      text,
      quotedText,
      media,
      replyText: async (reply, extra = {}) => {
        await sock.sendMessage(chatJid, { text: String(reply), ...extra }, { quoted: msg });
      },
      replyImage: async (buffer, caption = '') => {
        await sock.sendMessage(chatJid, { image: buffer, caption }, { quoted: msg });
      },
      replyAudio: async (buffer, ptt = true) => {
        await sock.sendMessage(
          chatJid,
          { audio: buffer, mimetype: 'audio/mpeg', ptt },
          { quoted: msg }
        );
      },
      getGroupMeta: async () => (isGroup ? sock.groupMetadata(chatJid) : null),
    };

    await this.onMessage(ctx);
  }

  async sendText(jid, text, extra = {}) {
    if (!this.sock || this.state !== 'connected') {
      throw new Error('WhatsApp is not connected.');
    }
    return this.sock.sendMessage(jid, { text: String(text), ...extra });
  }
}

function unwrapMessage(message) {
  if (!message) return null;
  if (message.ephemeralMessage?.message) return unwrapMessage(message.ephemeralMessage.message);
  if (message.viewOnceMessage?.message) return unwrapMessage(message.viewOnceMessage.message);
  if (message.viewOnceMessageV2?.message) return unwrapMessage(message.viewOnceMessageV2.message);
  if (message.documentWithCaptionMessage?.message) {
    return unwrapMessage(message.documentWithCaptionMessage.message);
  }
  return message;
}

function extractMessageText(m) {
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    ''
  );
}

function extractContextInfo(m) {
  return (
    m.extendedTextMessage?.contextInfo ||
    m.imageMessage?.contextInfo ||
    m.audioMessage?.contextInfo ||
    m.documentMessage?.contextInfo ||
    null
  );
}

function detectMedia(m) {
  if (m.imageMessage) {
    return {
      type: 'image',
      mimeType: m.imageMessage.mimetype || 'image/jpeg',
      fileName: 'image.jpg',
    };
  }
  if (m.audioMessage) {
    return {
      type: 'audio',
      mimeType: m.audioMessage.mimetype || 'audio/ogg',
      fileName: 'voice.ogg',
    };
  }
  if (m.documentMessage) {
    return {
      type: 'document',
      mimeType: m.documentMessage.mimetype || 'application/octet-stream',
      fileName: m.documentMessage.fileName || 'document',
    };
  }
  return null;
}
