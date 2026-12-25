import { getPersona, listPersonas } from '../ai/personalities.js';
import { extractPdfText } from '../utils/pdf.js';
import { searchWeb } from '../utils/webTools.js';

export function registerAiCommands(register) {
  register({
    name: 'ai',
    aliases: ['ask', 'chat'],
    category: 'AI',
    featureKey: 'ai',
    description: 'Ask Gemini AI (supports conversation history, images, PDFs, and voice notes).',
    usage: 'ai <prompt>',
    handler: async (ctx, args, services) => {
      const { db, gemini, configManager } = services;
      const prompt = args.join(' ').trim() || ctx.quotedText || '';
      const user = db.getUser(ctx.senderJid);
      const personaName = user?.persona || configManager.aiSettings.defaultPersona;

      if (ctx.media?.type === 'image') {
        if (!configManager.features.imageAnalysis) {
          return ctx.replyText('Image analysis is currently disabled by the admin.');
        }
        const buffer = await ctx.media.download();
        const answer = await gemini.analyzeMedia({
          buffer,
          mimeType: ctx.media.mimeType || 'image/jpeg',
          prompt: prompt || 'Describe this image clearly and answer any implied questions.',
          personaName,
        });
        db.incrementUserAi(ctx.senderJid);
        db.incrementMetric('ai_requests');
        return ctx.replyText(answer);
      }

      if (ctx.media?.type === 'audio') {
        if (!configManager.features.voiceTranscription) {
          return ctx.replyText('Voice transcription is currently disabled by the admin.');
        }
        const buffer = await ctx.media.download();
        const answer = await gemini.transcribeAudio({
          buffer,
          mimeType: ctx.media.mimeType || 'audio/ogg',
          extraPrompt: prompt,
        });
        db.incrementUserAi(ctx.senderJid);
        db.incrementMetric('ai_requests');
        return ctx.replyText(answer);
      }

      if (ctx.media?.type === 'document' && /pdf/i.test(ctx.media.mimeType || ctx.media.fileName || '')) {
        if (!configManager.features.pdfAnalysis) {
          return ctx.replyText('PDF analysis is currently disabled by the admin.');
        }
        const buffer = await ctx.media.download();
        const { totalPages, text } = await extractPdfText(buffer);
        const answer = await gemini.chat({
          prompt: `${prompt || 'Summarize this PDF document clearly with key points.'}\n\n--- PDF (${totalPages} pages) ---\n${text}`,
          personaName,
        });
        db.incrementUserAi(ctx.senderJid);
        db.incrementMetric('ai_requests');
        return ctx.replyText(answer);
      }

      if (!prompt) {
        return ctx.replyText(`Usage: ${configManager.runtime.prefix}ai <your question or prompt>`);
      }

      const historyLimit = configManager.aiSettings.maxHistoryTurns * 2;
      const history = db.getHistory(ctx.chatJid, historyLimit);
      const reply = await gemini.chat({ prompt, history, personaName });

      db.appendMessage(ctx.chatJid, 'user', prompt);
      db.appendMessage(ctx.chatJid, 'model', reply);
      db.incrementUserAi(ctx.senderJid);
      db.incrementMetric('ai_requests');

      return ctx.replyText(reply);
    },
  });

  register({
    name: 'persona',
    aliases: ['mode'],
    category: 'AI',
    featureKey: 'ai',
    description: 'View or switch your AI assistant personality.',
    usage: 'persona [name]',
    handler: async (ctx, args, { db, configManager }) => {
      const target = args[0]?.toLowerCase().trim();
      const personas = listPersonas();
      if (!target) {
        const user = db.getUser(ctx.senderJid);
        const current = user?.persona || configManager.aiSettings.defaultPersona;
        const lines = personas.map(
          (p) => `• *${p.name}* (${p.label})${p.name === current ? ' [active]' : ''} — ${p.description}`
        );
        return ctx.replyText(
          `*AI Personalities*\n\n${lines.join('\n')}\n\nSwitch with: ${configManager.runtime.prefix}persona <name>`
        );
      }

      const found = personas.find((p) => p.name === target);
      if (!found) {
        return ctx.replyText(`Unknown persona "${target}". Available: ${personas.map((p) => p.name).join(', ')}`);
      }
      db.setUserPersona(ctx.senderJid, found.name);
      return ctx.replyText(`Persona switched to *${found.label}* (${found.name}).`);
    },
  });

  register({
    name: 'reset',
    aliases: ['clear', 'newchat'],
    category: 'AI',
    featureKey: 'ai',
    description: 'Clear conversation history for this chat.',
    usage: 'reset',
    handler: async (ctx, _args, { db }) => {
      db.clearHistory(ctx.chatJid);
      return ctx.replyText('Conversation history cleared for this chat.');
    },
  });

  register({
    name: 'translate',
    aliases: ['tr'],
    category: 'AI',
    featureKey: 'ai',
    description: 'Translate text into any target language.',
    usage: 'translate <language> <text>',
    handler: async (ctx, args, { gemini, db, configManager }) => {
      const lang = args[0];
      const text = args.slice(1).join(' ').trim() || ctx.quotedText;
      if (!lang || !text) {
        return ctx.replyText(`Usage: ${configManager.runtime.prefix}translate <language> <text>`);
      }
      const res = await gemini.chat({
        prompt: `Translate the following text into ${lang}. Preserve meaning and tone:\n\n${text}`,
        personaName: 'translator',
      });
      db.incrementMetric('ai_requests');
      return ctx.replyText(res);
    },
  });

  register({
    name: 'code',
    aliases: ['dev'],
    category: 'AI',
    featureKey: 'ai',
    description: 'Get senior software engineering help, debugging, or code.',
    usage: 'code <request>',
    handler: async (ctx, args, { gemini, db, configManager }) => {
      const prompt = args.join(' ').trim() || ctx.quotedText;
      if (!prompt) {
        return ctx.replyText(`Usage: ${configManager.runtime.prefix}code <coding question or code snippet>`);
      }
      const res = await gemini.chat({ prompt, personaName: 'coder' });
      db.incrementMetric('ai_requests');
      return ctx.replyText(res);
    },
  });

  register({
    name: 'research',
    aliases: ['deep'],
    category: 'AI',
    featureKey: 'ai',
    description: 'Research a topic using Google Search grounding or web fallback + Gemini.',
    usage: 'research <topic>',
    handler: async (ctx, args, { gemini, db, configManager }) => {
      const query = args.join(' ').trim() || ctx.quotedText;
      if (!query) {
        return ctx.replyText(`Usage: ${configManager.runtime.prefix}research <topic>`);
      }

      let answer = await gemini.researchWithGrounding({ query });
      if (!answer) {
        const webResults = await searchWeb(query);
        const context = webResults
          .map((r, i) => `[${i + 1}] ${r.title} (${r.url})\n${r.snippet}`)
          .join('\n\n');
        answer = await gemini.chat({
          prompt: `Research "${query}" using these search snippets and your knowledge:\n\n${context || 'No live snippets available.'}`,
          personaName: 'researcher',
        });
      }
      db.incrementMetric('ai_requests');
      return ctx.replyText(answer);
    },
  });

  register({
    name: 'summarize',
    aliases: ['tldr', 'sum'],
    category: 'AI',
    featureKey: 'ai',
    description: 'Summarize long text, quoted messages, or attached PDFs.',
    usage: 'summarize [text]',
    handler: async (ctx, args, { gemini, db, configManager }) => {
      if (ctx.media?.type === 'document' && /pdf/i.test(ctx.media.mimeType || ctx.media.fileName || '')) {
        const buffer = await ctx.media.download();
        const { totalPages, text } = await extractPdfText(buffer);
        const res = await gemini.chat({
          prompt: `Provide a clear executive summary and key bullet points of this ${totalPages}-page PDF:\n\n${text}`,
          personaName: 'concise',
        });
        db.incrementMetric('ai_requests');
        return ctx.replyText(res);
      }

      const text = args.join(' ').trim() || ctx.quotedText;
      if (!text) {
        return ctx.replyText(`Usage: ${configManager.runtime.prefix}summarize <text> (or reply to a message / attach a PDF)`);
      }
      const res = await gemini.chat({
        prompt: `Summarize the following concisely in bullet points:\n\n${text}`,
        personaName: 'concise',
      });
      db.incrementMetric('ai_requests');
      return ctx.replyText(res);
    },
  });

  register({
    name: 'transcribe',
    aliases: ['stt', 'voice'],
    category: 'AI',
    featureKey: 'voiceTranscription',
    description: 'Transcribe a voice note or audio message (reply to or send with audio).',
    usage: 'transcribe [optional question]',
    handler: async (ctx, args, { gemini, db }) => {
      if (ctx.media?.type !== 'audio') {
        return ctx.replyText('Reply to a voice note/audio message with !transcribe, or caption an audio file.');
      }
      const buffer = await ctx.media.download();
      const text = await gemini.transcribeAudio({
        buffer,
        mimeType: ctx.media.mimeType || 'audio/ogg',
        extraPrompt: args.join(' ').trim(),
      });
      db.incrementMetric('ai_requests');
      return ctx.replyText(text);
    },
  });

  register({
    name: 'imagine',
    aliases: ['img', 'draw'],
    category: 'AI',
    featureKey: 'imageGen',
    description: 'Generate an image from a text prompt using Gemini Imagen.',
    usage: 'imagine <prompt>',
    handler: async (ctx, args, { gemini, db, configManager }) => {
      const prompt = args.join(' ').trim();
      if (!prompt) {
        return ctx.replyText(`Usage: ${configManager.runtime.prefix}imagine <image description>`);
      }
      try {
        const { buffer } = await gemini.generateImage({ prompt });
        db.incrementMetric('ai_requests');
        return ctx.replyImage(buffer, `Generated: ${prompt}`);
      } catch (err) {
        return ctx.replyText(
          `Image generation unavailable for this API key/model (${err.message}). Verify Imagen access in Google AI Studio.`
        );
      }
    },
  });
}
