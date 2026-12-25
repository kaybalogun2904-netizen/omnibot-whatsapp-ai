import { fetchWithTimeout } from '../utils/http.js';

/**
 * Official Meta WhatsApp Cloud API adapter (Compliant Alternative).
 * Activated when WHATSAPP_MODE=cloud in environment variables.
 */
export class WhatsAppCloudAdapter {
  constructor({ configManager, logger, onMessage }) {
    this.configManager = configManager;
    this.logger = logger;
    this.onMessage = onMessage;
    this.state = 'ready';
  }

  getStatus() {
    const configured = Boolean(
      this.configManager.base.cloudToken && this.configManager.base.cloudPhoneId
    );
    return {
      mode: 'cloud',
      state: configured ? 'connected' : 'unconfigured',
      qrDataUrl: null,
      pairingCode: null,
      connectedUser: configured ? { id: this.configManager.base.cloudPhoneId, name: 'Meta Cloud API' } : null,
      lastError: configured ? null : 'Set WHATSAPP_CLOUD_TOKEN and WHATSAPP_CLOUD_PHONE_ID.',
      reconnectAttempt: 0,
    };
  }

  async start() {
    this.logger.info('whatsapp-cloud', 'WhatsApp Cloud API adapter active (webhook mode at /webhook/whatsapp)');
  }

  async stop() {
    this.state = 'disconnected';
  }

  verifyWebhook(query) {
    const mode = query['hub.mode'];
    const token = query['hub.verify_token'];
    const challenge = query['hub.challenge'];
    if (
      mode === 'subscribe' &&
      token &&
      token === this.configManager.base.cloudVerifyToken
    ) {
      return { ok: true, challenge };
    }
    return { ok: false };
  }

  async handleWebhook(payload) {
    const entry = payload?.entry?.[0];
    const change = entry?.changes?.[0]?.value;
    const msg = change?.messages?.[0];
    if (!msg) return;

    const senderPhone = String(msg.from || '').replace(/[^\d]/g, '');
    const senderJid = `${senderPhone}@s.whatsapp.net`;
    const contactName = change?.contacts?.[0]?.profile?.name || senderPhone;
    const text = msg.text?.body || msg.image?.caption || msg.document?.caption || '';

    const ctx = {
      senderJid,
      senderPhone,
      senderName: contactName,
      chatJid: senderJid,
      isGroup: false,
      isFromMe: false,
      text,
      quotedText: '',
      media: null,
      replyText: async (reply) => this.sendText(senderPhone, reply),
      replyImage: async () => this.sendText(senderPhone, 'Image replies require media upload setup in Cloud API mode.'),
      replyAudio: async () => this.sendText(senderPhone, 'Audio replies require media upload setup in Cloud API mode.'),
      getGroupMeta: async () => null,
    };

    await this.onMessage(ctx);
  }

  async sendText(toPhoneOrJid, text) {
    const token = this.configManager.base.cloudToken;
    const phoneId = this.configManager.base.cloudPhoneId;
    if (!token || !phoneId) {
      throw new Error('WhatsApp Cloud API credentials are not configured.');
    }
    const to = String(toPhoneOrJid).split('@')[0].replace(/[^\d]/g, '');
    const url = `https://graph.facebook.com/v21.0/${phoneId}/messages`;
    const res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'text',
        text: { body: String(text).slice(0, 4096) },
      }),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Cloud API send failed (${res.status}): ${errText}`);
    }
  }
}
