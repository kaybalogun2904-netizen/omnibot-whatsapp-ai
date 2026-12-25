import { extractText } from 'unpdf';

export async function extractPdfText(buffer, { maxChars = 18000 } = {}) {
  if (!buffer || buffer.length === 0) {
    throw new Error('Empty PDF buffer.');
  }
  const uint8 = new Uint8Array(buffer);
  const { totalPages, text } = await extractText(uint8, { mergePages: true });
  const cleaned = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const truncated = cleaned.length > maxChars;
  return {
    totalPages: totalPages || 0,
    text: truncated ? `${cleaned.slice(0, maxChars)}\n\n[Truncated after ${maxChars} characters]` : cleaned,
    truncated,
  };
}
