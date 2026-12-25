import crypto from 'node:crypto';

function hashWithSalt(password, salt) {
  return crypto.scryptSync(String(password), salt, 32).toString('hex');
}

export class DashboardAuth {
  constructor({ envPassword = '', db = null } = {}) {
    this.db = db;
    this.envPassword = String(envPassword || '').trim();
    this.ephemeralToken = null;
    this.hmacSecret = crypto.randomBytes(32);

    if (!this.envPassword) {
      this.ephemeralToken = crypto.randomBytes(18).toString('base64url');
    }
  }

  attachDb(db) {
    this.db = db;
    const savedSecret = db.getSetting('dashboard_hmac_secret');
    if (typeof savedSecret === 'string' && savedSecret.length === 64) {
      this.hmacSecret = Buffer.from(savedSecret, 'hex');
    } else {
      db.setSetting('dashboard_hmac_secret', this.hmacSecret.toString('hex'));
    }
  }

  hasConfiguredPassword() {
    if (this.envPassword) return true;
    const stored = this.db?.getSetting('dashboard_password_hash');
    return Boolean(stored && stored.salt && stored.hash);
  }

  getBootTokenIfEphemeral() {
    if (this.hasConfiguredPassword()) return null;
    return this.ephemeralToken;
  }

  verifyCredential(candidate) {
    if (typeof candidate !== 'string' || !candidate) return false;

    const stored = this.db?.getSetting('dashboard_password_hash');
    if (stored && stored.salt && stored.hash) {
      const expected = Buffer.from(stored.hash, 'hex');
      const actual = Buffer.from(hashWithSalt(candidate, stored.salt), 'hex');
      return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
    }

    const target = this.envPassword || this.ephemeralToken;
    if (!target) return false;
    const a = Buffer.from(candidate);
    const b = Buffer.from(target);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  setPassword(newPassword) {
    const clean = String(newPassword || '').trim();
    if (clean.length < 8) {
      throw new Error('Password must be at least 8 characters.');
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = hashWithSalt(clean, salt);
    this.db?.setSetting('dashboard_password_hash', { salt, hash });
    this.ephemeralToken = null;
  }

  createSessionToken(ttlMs = 24 * 60 * 60 * 1000) {
    const exp = Date.now() + ttlMs;
    const nonce = crypto.randomBytes(12).toString('hex');
    const payload = `${exp}.${nonce}`;
    const sig = crypto.createHmac('sha256', this.hmacSecret).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }

  verifySessionToken(token) {
    if (typeof token !== 'string') return false;
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const [expStr, nonce, sig] = parts;
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || exp < Date.now() || !nonce || !sig) return false;

    const payload = `${expStr}.${nonce}`;
    const expected = crypto.createHmac('sha256', this.hmacSecret).update(payload).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  extractTokenFromRequest(req) {
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
      return authHeader.slice(7).trim();
    }
    const customHeader = req.headers['x-omnibot-token'];
    if (typeof customHeader === 'string' && customHeader.trim()) {
      return customHeader.trim();
    }
    const cookieHeader = req.headers.cookie || '';
    for (const chunk of cookieHeader.split(';')) {
      const [k, ...rest] = chunk.trim().split('=');
      if (k === 'omnibot_session') {
        return decodeURIComponent(rest.join('='));
      }
    }
    return '';
  }

  isAuthorized(req) {
    const token = this.extractTokenFromRequest(req);
    if (!token) return false;
    return this.verifySessionToken(token) || this.verifyCredential(token);
  }
}
