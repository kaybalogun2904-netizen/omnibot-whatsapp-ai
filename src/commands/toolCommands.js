import {
  convertCurrency,
  evaluateMath,
  fetchUrlContent,
  generateQrBuffer,
  getNews,
  getWeather,
  searchWeb,
  textToSpeechBuffer,
} from '../utils/webTools.js';

export function registerToolCommands(register) {
  register({
    name: 'search',
    aliases: ['web', 'ddg'],
    category: 'Tools',
    featureKey: 'webSearch',
    description: 'Search the web for live results.',
    usage: 'search <query>',
    handler: async (ctx, args, { configManager, db }) => {
      const query = args.join(' ').trim();
      if (!query) return ctx.replyText(`Usage: ${configManager.runtime.prefix}search <query>`);
      const items = await searchWeb(query);
      db.incrementMetric('tool_requests');
      if (!items.length) {
        return ctx.replyText(`No web results found for "${query}".`);
      }
      const formatted = items
        .map((r, i) => `*${i + 1}. ${r.title}*\n${r.snippet ? `${r.snippet}\n` : ''}${r.url}`)
        .join('\n\n');
      return ctx.replyText(`*Web Search: ${query}*\n\n${formatted}`);
    },
  });

  register({
    name: 'weather',
    aliases: ['w'],
    category: 'Tools',
    featureKey: 'weather',
    description: 'Get live weather & 3-day forecast for any city.',
    usage: 'weather <city>',
    handler: async (ctx, args, { configManager, db }) => {
      const city = args.join(' ').trim();
      if (!city) return ctx.replyText(`Usage: ${configManager.runtime.prefix}weather <city>`);
      const w = await getWeather(city);
      db.incrementMetric('tool_requests');
      const days = w.days
        .map((d) => `• ${d.date}: ${d.condition} (${d.minC}°C – ${d.maxC}°C)`)
        .join('\n');
      return ctx.replyText(
        `*Weather: ${w.location}*\nCondition: ${w.condition}\nTemp: ${w.temperatureC}°C (feels like ${w.feelsLikeC}°C)\nHumidity: ${w.humidity}% | Wind: ${w.windKmh} km/h\n\n*Forecast:*\n${days}`
      );
    },
  });

  register({
    name: 'news',
    aliases: ['headlines'],
    category: 'Tools',
    featureKey: 'news',
    description: 'Get latest news headlines (optionally filtered by topic).',
    usage: 'news [topic]',
    handler: async (ctx, args, { db }) => {
      const topic = args.join(' ').trim();
      const items = await getNews(topic);
      db.incrementMetric('tool_requests');
      if (!items.length) return ctx.replyText('No headlines found right now.');
      const formatted = items
        .map((n, i) => `*${i + 1}.* ${n.title}${n.source ? ` _(${n.source})_` : ''}\n${n.link}`)
        .join('\n\n');
      return ctx.replyText(`*${topic ? `News: ${topic}` : 'Top Headlines'}*\n\n${formatted}`);
    },
  });

  register({
    name: 'currency',
    aliases: ['fx', 'convert'],
    category: 'Tools',
    featureKey: 'currency',
    description: 'Convert currency using live exchange rates.',
    usage: 'currency <amount> <FROM> <TO>',
    handler: async (ctx, args, { configManager, db }) => {
      if (args.length < 3) {
        return ctx.replyText(`Usage: ${configManager.runtime.prefix}currency 100 USD NGN`);
      }
      const [amount, from, to] = args;
      const res = await convertCurrency(amount, from, to);
      db.incrementMetric('tool_requests');
      return ctx.replyText(
        `*Currency Conversion*\n${res.amount.toLocaleString()} ${res.from} = *${res.converted.toLocaleString(undefined, {
          maximumFractionDigits: 4,
        })} ${res.to}*\nRate: 1 ${res.from} = ${res.rate} ${res.to}`
      );
    },
  });

  register({
    name: 'calc',
    aliases: ['math', 'eval'],
    category: 'Tools',
    featureKey: 'calc',
    description: 'Evaluate mathematical expressions and unit conversions.',
    usage: 'calc <expression>',
    handler: async (ctx, args, { configManager, db }) => {
      const expr = args.join(' ').trim();
      if (!expr) return ctx.replyText(`Usage: ${configManager.runtime.prefix}calc (25 * 4) / 2`);
      const out = evaluateMath(expr);
      db.incrementMetric('tool_requests');
      return ctx.replyText(`\`${expr}\` = *${out}*`);
    },
  });

  register({
    name: 'qr',
    aliases: ['qrcode'],
    category: 'Tools',
    featureKey: 'qr',
    description: 'Generate a scannable QR code image for any text or URL.',
    usage: 'qr <text or url>',
    handler: async (ctx, args, { configManager, db }) => {
      const text = args.join(' ').trim() || ctx.quotedText;
      if (!text) return ctx.replyText(`Usage: ${configManager.runtime.prefix}qr https://example.com`);
      const buffer = await generateQrBuffer(text);
      db.incrementMetric('tool_requests');
      return ctx.replyImage(buffer, `QR Code for: ${text.slice(0, 120)}`);
    },
  });

  register({
    name: 'tts',
    aliases: ['say', 'speak'],
    category: 'Tools',
    featureKey: 'tts',
    description: 'Convert text into a spoken WhatsApp voice note.',
    usage: 'tts [lang:en] <text>',
    handler: async (ctx, args, { configManager, db }) => {
      let lang = 'en';
      let textParts = args;
      if (args[0]?.startsWith('lang:')) {
        lang = args[0].slice(5).trim() || 'en';
        textParts = args.slice(1);
      }
      const text = textParts.join(' ').trim() || ctx.quotedText;
      if (!text) {
        return ctx.replyText(`Usage: ${configManager.runtime.prefix}tts [lang:en] Hello world`);
      }
      const audioBuffer = await textToSpeechBuffer(text, lang);
      db.incrementMetric('tool_requests');
      return ctx.replyAudio(audioBuffer, true);
    },
  });

  register({
    name: 'url',
    aliases: ['readurl', 'webpage'],
    category: 'Tools',
    featureKey: 'urlSummary',
    description: 'Fetch and summarize a public webpage URL using Gemini.',
    usage: 'url <https://...>',
    handler: async (ctx, args, { configManager, gemini, db }) => {
      const rawUrl = args[0]?.trim();
      if (!rawUrl) return ctx.replyText(`Usage: ${configManager.runtime.prefix}url https://example.com`);
      const page = await fetchUrlContent(rawUrl);
      db.incrementMetric('tool_requests');
      if (gemini.isConfigured()) {
        const summary = await gemini.chat({
          prompt: `Summarize this webpage cleanly in bullet points.\nTitle: ${page.title}\nURL: ${page.url}\n\nContent:\n${page.text}`,
          personaName: 'concise',
        });
        return ctx.replyText(`*${page.title}*\n${page.url}\n\n${summary}`);
      }
      return ctx.replyText(`*${page.title}*\n${page.url}\n\n${page.text.slice(0, 1000)}`);
    },
  });
}
