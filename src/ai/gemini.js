import { GoogleGenAI } from '@google/genai';
import { getPersona } from './personalities.js';

export class GeminiEngine {
  constructor({ configManager, logger }) {
    this.configManager = configManager;
    this.logger = logger;
    this._cachedKey = null;
    this._client = null;
  }

  #getClient() {
    const apiKey = this.configManager.base.geminiApiKey;
    if (!apiKey) {
      throw new Error(
        'GEMINI_API_KEY is not configured. Add it in .env, Bot-Hosting.net Environment variables, or the Web Dashboard.'
      );
    }
    if (!this._client || this._cachedKey !== apiKey) {
      this._client = new GoogleGenAI({ apiKey });
      this._cachedKey = apiKey;
    }
    return this._client;
  }

  isConfigured() {
    return Boolean(this.configManager.base.geminiApiKey);
  }

  async #withRetry(fn, retries = 2) {
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await fn();
      } catch (err) {
        lastErr = err;
        const msg = String(err?.message || err);
        const transient = /429|503|500|timeout|ECONNRESET|ETIMEDOUT|RESOURCE_EXHAUSTED/i.test(msg);
        if (!transient || attempt === retries) {
          throw err;
        }
        const delayMs = 1000 * (attempt + 1);
        this.logger.warn('gemini', `Transient API error, retrying in ${delayMs}ms: ${msg}`);
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
    throw lastErr;
  }

  #buildSystemInstruction(personaName) {
    const persona = getPersona(personaName || this.configManager.aiSettings.defaultPersona);
    const extra = this.configManager.aiSettings.systemPromptExtra?.trim();
    const botName = this.configManager.runtime.botName || 'OMNIBOT';
    const parts = [`Your display name is ${botName}.`, persona.systemPrompt];
    if (extra) parts.push(`Additional instructions:\n${extra}`);
    return parts.join('\n\n');
  }

  async chat({ prompt, history = [], personaName = null }) {
    const client = this.#getClient();
    const { model, temperature } = this.configManager.aiSettings;

    const contents = [];
    for (const turn of history) {
      const role = turn.role === 'model' || turn.role === 'assistant' ? 'model' : 'user';
      if (turn.content) {
        contents.push({ role, parts: [{ text: String(turn.content) }] });
      }
    }
    contents.push({ role: 'user', parts: [{ text: prompt }] });

    const response = await this.#withRetry(() =>
      client.models.generateContent({
        model,
        contents,
        config: {
          systemInstruction: this.#buildSystemInstruction(personaName),
          temperature,
        },
      })
    );

    const text = response?.text?.trim();
    if (!text) {
      throw new Error('Gemini returned an empty response.');
    }
    return text;
  }

  async analyzeMedia({ buffer, mimeType, prompt, personaName = null }) {
    const client = this.#getClient();
    const { model, temperature } = this.configManager.aiSettings;

    const response = await this.#withRetry(() =>
      client.models.generateContent({
        model,
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  data: buffer.toString('base64'),
                  mimeType,
                },
              },
              { text: prompt },
            ],
          },
        ],
        config: {
          systemInstruction: this.#buildSystemInstruction(personaName),
          temperature,
        },
      })
    );

    return response?.text?.trim() || 'Could not extract an answer from the media.';
  }

  async transcribeAudio({ buffer, mimeType = 'audio/ogg', extraPrompt = '' }) {
    const prompt = extraPrompt
      ? `Transcribe this voice message accurately, then address this request: ${extraPrompt}`
      : 'Transcribe this voice message accurately verbatim. If it is in another language, provide the original transcription followed by an English translation if helpful. Keep formatting clean for WhatsApp.';
    return this.analyzeMedia({ buffer, mimeType, prompt });
  }

  async researchWithGrounding({ query }) {
    const client = this.#getClient();
    const { model } = this.configManager.aiSettings;

    try {
      const response = await this.#withRetry(() =>
        client.models.generateContent({
          model,
          contents: `Research the following topic thoroughly and provide a well-structured WhatsApp-friendly summary with key facts:\n\n${query}`,
          config: {
            systemInstruction: this.#buildSystemInstruction('researcher'),
            tools: [{ googleSearch: {} }],
            temperature: 0.3,
          },
        })
      );

      const text = response?.text?.trim();
      const chunks = response?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
      const links = chunks
        .map((c) => (c.web?.uri ? `• ${c.web.title || c.web.uri}: ${c.web.uri}` : null))
        .filter(Boolean)
        .slice(0, 5);

      if (text) {
        return links.length ? `${text}\n\n*Sources:*\n${links.join('\n')}` : text;
      }
    } catch (err) {
      this.logger.warn('gemini', `Google Search grounding unavailable, falling back: ${err.message}`);
    }

    return null;
  }

  async generateImage({ prompt }) {
    const client = this.#getClient();
    const imageModel = this.configManager.aiSettings.imageModel || 'imagen-3.0-generate-002';

    const response = await this.#withRetry(
      () =>
        client.models.generateImages({
          model: imageModel,
          prompt,
          config: {
            numberOfImages: 1,
            outputMimeType: 'image/png',
          },
        }),
      1
    );

    const imageBytes = response?.generatedImages?.[0]?.image?.imageBytes;
    if (!imageBytes) {
      throw new Error('No image bytes returned by Gemini Imagen API.');
    }
    return {
      buffer: Buffer.from(imageBytes, 'base64'),
      mimeType: 'image/png',
    };
  }
}
