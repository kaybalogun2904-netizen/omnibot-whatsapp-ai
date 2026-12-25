import fs from 'node:fs';
import path from 'node:path';
import pino from 'pino';

export class AppLogger {
  constructor({ logsDir = './logs', level = 'info', maxBuffer = 250 } = {}) {
    fs.mkdirSync(logsDir, { recursive: true });
    this.logFile = path.join(logsDir, 'omnibot.log');
    this.maxBuffer = maxBuffer;
    this.buffer = [];
    this.listeners = new Set();

    const fileStream = pino.destination({
      dest: this.logFile,
      sync: false,
      mkdir: true,
    });

    const prettyConsole = {
      write: (chunk) => {
        try {
          const obj = JSON.parse(chunk);
          const time = new Date(obj.time || Date.now()).toISOString().slice(11, 19);
          const lvl = (obj.levelLabel || levelFromNum(obj.level)).toUpperCase().padEnd(5);
          const mod = obj.module ? `[${obj.module}] ` : '';
          process.stdout.write(`${time} ${lvl} ${mod}${obj.msg || ''}\n`);
          this.#pushEntry({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            timestamp: new Date(obj.time || Date.now()).toISOString(),
            level: levelFromNum(obj.level),
            module: obj.module || 'core',
            message: obj.msg || '',
          });
        } catch {
          process.stdout.write(chunk);
        }
      },
    };

    this.pino = pino(
      {
        level,
        base: undefined,
      },
      pino.multistream([
        { stream: prettyConsole, level },
        { stream: fileStream, level },
      ])
    );

    // Silence Baileys noisy internal logger by default unless debug
    this.baileysLogger = pino({ level: level === 'trace' ? 'debug' : 'silent' });
  }

  #pushEntry(entry) {
    this.buffer.push(entry);
    if (this.buffer.length > this.maxBuffer) {
      this.buffer.shift();
    }
    for (const cb of this.listeners) {
      try {
        cb(entry);
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  child(moduleName) {
    return this.pino.child({ module: moduleName });
  }

  info(moduleName, message, meta = {}) {
    this.pino.info({ module: moduleName, ...meta }, message);
  }

  warn(moduleName, message, meta = {}) {
    this.pino.warn({ module: moduleName, ...meta }, message);
  }

  error(moduleName, message, meta = {}) {
    this.pino.error({ module: moduleName, ...meta }, message);
  }

  debug(moduleName, message, meta = {}) {
    this.pino.debug({ module: moduleName, ...meta }, message);
  }

  getRecent(limit = 100) {
    const n = Math.max(1, Math.min(this.maxBuffer, Number(limit) || 100));
    return this.buffer.slice(-n).reverse();
  }

  subscribe(callback) {
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }
}

function levelFromNum(num) {
  if (num >= 60) return 'fatal';
  if (num >= 50) return 'error';
  if (num >= 40) return 'warn';
  if (num >= 30) return 'info';
  if (num >= 20) return 'debug';
  return 'trace';
}
