import * as cheerio from 'cheerio';
import { evaluate } from 'mathjs';
import QRCode from 'qrcode';
import { getAllAudioBase64 } from 'google-tts-api';
import { fetchWithTimeout, validatePublicHttpUrl } from './http.js';

export async function searchWeb(query) {
  const results = [];

  // 1. DuckDuckGo HTML search
  try {
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const res = await fetchWithTimeout(url, {
      headers: {
        Accept: 'text/html',
      },
    });
    if (res.ok) {
      const html = await res.text();
      const $ = cheerio.load(html);
      $('.result').each((_, el) => {
        if (results.length >= 5) return;
        const titleEl = $(el).find('.result__a').first();
        const snippetEl = $(el).find('.result__snippet').first();
        const title = titleEl.text().trim();
        let href = titleEl.attr('href') || '';
        const uddgMatch = href.match(/[?&]uddg=([^&]+)/);
        if (uddgMatch) {
          href = decodeURIComponent(uddgMatch[1]);
        }
        const snippet = snippetEl.text().trim();
        if (title && href) {
          results.push({ title, url: href, snippet });
        }
      });
    }
  } catch {
    // Fall through to Wikipedia / Instant Answer fallback
  }

  // 2. Wikipedia fallback if DuckDuckGo returned nothing (e.g., rate-limited on shared hosting)
  if (results.length === 0) {
    const wikiUrl = `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(
      query
    )}&limit=5&namespace=0&format=json`;
    const res = await fetchWithTimeout(wikiUrl);
    if (res.ok) {
      const data = await res.json();
      const titles = data[1] || [];
      const descs = data[2] || [];
      const urls = data[3] || [];
      for (let i = 0; i < titles.length; i++) {
        results.push({
          title: titles[i],
          snippet: descs[i] || '',
          url: urls[i],
        });
      }
    }
  }

  return results;
}

const WEATHER_CODES = {
  0: 'Clear sky',
  1: 'Mainly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Fog',
  48: 'Depositing rime fog',
  51: 'Light drizzle',
  53: 'Moderate drizzle',
  55: 'Dense drizzle',
  61: 'Slight rain',
  63: 'Moderate rain',
  65: 'Heavy rain',
  71: 'Slight snow',
  73: 'Moderate snow',
  75: 'Heavy snow',
  80: 'Rain showers',
  81: 'Moderate rain showers',
  82: 'Violent rain showers',
  95: 'Thunderstorm',
  96: 'Thunderstorm with hail',
};

export async function getWeather(location) {
  const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
    location
  )}&count=1&language=en&format=json`;
  const geoRes = await fetchWithTimeout(geoUrl);
  if (!geoRes.ok) throw new Error('Weather geocoding service unavailable.');
  const geo = await geoRes.json();
  const place = geo.results?.[0];
  if (!place) {
    throw new Error(`Location not found: "${location}"`);
  }

  const forecastUrl = `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=3`;
  const fRes = await fetchWithTimeout(forecastUrl);
  if (!fRes.ok) throw new Error('Weather forecast service unavailable.');
  const forecast = await fRes.json();

  const cur = forecast.current || {};
  const daily = forecast.daily || {};
  return {
    location: [place.name, place.admin1, place.country].filter(Boolean).join(', '),
    temperatureC: cur.temperature_2m,
    feelsLikeC: cur.apparent_temperature,
    humidity: cur.relative_humidity_2m,
    windKmh: cur.wind_speed_10m,
    condition: WEATHER_CODES[cur.weather_code] || `Code ${cur.weather_code}`,
    days: (daily.time || []).map((date, idx) => ({
      date,
      minC: daily.temperature_2m_min?.[idx],
      maxC: daily.temperature_2m_max?.[idx],
      condition: WEATHER_CODES[daily.weather_code?.[idx]] || 'Mixed',
    })),
  };
}

export async function getNews(topic = '') {
  const rssUrl = topic
    ? `https://news.google.com/rss/search?q=${encodeURIComponent(topic)}&hl=en-US&gl=US&ceid=US:en`
    : 'https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en';

  const res = await fetchWithTimeout(rssUrl);
  if (!res.ok) throw new Error('News feed unavailable.');
  const xml = await res.text();
  const $ = cheerio.load(xml, { xmlMode: true });
  const items = [];
  $('item').each((_, el) => {
    if (items.length >= 6) return;
    const title = $(el).find('title').text().trim();
    const link = $(el).find('link').text().trim();
    const pubDate = $(el).find('pubDate').text().trim();
    const source = $(el).find('source').text().trim();
    if (title) {
      items.push({ title, link, pubDate, source });
    }
  });
  return items;
}

export async function convertCurrency(amount, fromCode, toCode) {
  const num = Number(amount);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error('Please provide a valid positive number for amount.');
  }
  const from = String(fromCode || '').toUpperCase().trim();
  const to = String(toCode || '').toUpperCase().trim();
  if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) {
    throw new Error('Currency codes must be 3-letter ISO codes (e.g., USD, EUR, NGN, GBP).');
  }

  const url = `https://open.er-api.com/v6/latest/${from}`;
  const res = await fetchWithTimeout(url);
  if (!res.ok) throw new Error('Currency exchange API unavailable.');
  const data = await res.json();
  if (data.result !== 'success' || !data.rates?.[to]) {
    throw new Error(`Unsupported currency pair: ${from} -> ${to}`);
  }
  const rate = data.rates[to];
  return {
    amount: num,
    from,
    to,
    rate,
    converted: num * rate,
    updatedAt: data.time_last_update_utc || '',
  };
}

export function evaluateMath(expression) {
  const clean = String(expression || '').trim();
  if (!clean || clean.length > 300) {
    throw new Error('Provide a mathematical expression (up to 300 characters).');
  }
  const result = evaluate(clean);
  if (typeof result === 'function') {
    throw new Error('Expression evaluated to a function, not a value.');
  }
  return typeof result === 'object' && result !== null ? result.toString() : String(result);
}

export async function generateQrBuffer(text) {
  const clean = String(text || '').trim();
  if (!clean) throw new Error('Provide text or a URL to encode into a QR code.');
  return QRCode.toBuffer(clean, {
    type: 'png',
    width: 512,
    margin: 2,
    errorCorrectionLevel: 'M',
  });
}

export async function fetchUrlContent(rawUrl) {
  const safeUrl = validatePublicHttpUrl(rawUrl);
  const res = await fetchWithTimeout(safeUrl, {
    headers: { Accept: 'text/html,application/xhtml+xml,text/plain' },
  });
  if (!res.ok) {
    throw new Error(`Target site responded with HTTP ${res.status}`);
  }

  const contentType = res.headers.get('content-type') || '';
  const body = await res.text();

  if (!contentType.includes('html')) {
    return {
      url: safeUrl,
      title: safeUrl,
      text: body.slice(0, 12_000),
    };
  }

  const $ = cheerio.load(body);
  $('script, style, noscript, iframe, svg').remove();
  const title = $('title').first().text().trim() || safeUrl;
  const metaDesc = $('meta[name="description"]').attr('content')?.trim() || '';
  const mainText = $('article, main, body')
    .first()
    .text()
    .replace(/\s+/g, ' ')
    .trim();

  const combined = metaDesc ? `${metaDesc}\n\n${mainText}` : mainText;
  return {
    url: safeUrl,
    title,
    text: combined.slice(0, 14_000),
  };
}

export async function textToSpeechBuffer(text, lang = 'en') {
  const clean = String(text || '').trim();
  if (!clean) throw new Error('Provide text to convert to speech.');
  const segments = await getAllAudioBase64(clean.slice(0, 1000), {
    lang,
    slow: false,
    host: 'https://translate.google.com',
    timeout: 10_000,
  });
  const buffers = segments.map((seg) => Buffer.from(seg.base64, 'base64'));
  return Buffer.concat(buffers);
}
