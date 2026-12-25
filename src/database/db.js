import fs from 'node:fs';
import path from 'node:path';
import initSqlJs from 'sql.js';

export class BotDatabase {
  constructor(dbPath) {
    this.dbPath = dbPath;
    this.db = null;
    this.saveTimer = null;
    this.dirty = false;
  }

  async init() {
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    const SQL = await initSqlJs();

    if (fs.existsSync(this.dbPath)) {
      const buffer = fs.readFileSync(this.dbPath);
      this.db = new SQL.Database(buffer);
    } else {
      this.db = new SQL.Database();
    }

    this.#createSchema();
    this.flushSync();
    return this;
  }

  #createSchema() {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS users (
        jid TEXT PRIMARY KEY,
        phone TEXT NOT NULL,
        name TEXT DEFAULT '',
        role TEXT DEFAULT 'user',
        is_banned INTEGER DEFAULT 0,
        persona TEXT DEFAULT '',
        message_count INTEGER DEFAULT 0,
        ai_count INTEGER DEFAULT 0,
        last_seen TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS conversations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        jid TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_conversations_jid ON conversations(jid, id);

      CREATE TABLE IF NOT EXISTS notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        jid TEXT NOT NULL,
        title TEXT DEFAULT '',
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS todos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        jid TEXT NOT NULL,
        task TEXT NOT NULL,
        done INTEGER DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS reminders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        jid TEXT NOT NULL,
        chat_jid TEXT NOT NULL,
        message TEXT NOT NULL,
        remind_at TEXT NOT NULL,
        sent INTEGER DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS custom_commands (
        trigger TEXT PRIMARY KEY,
        response TEXT NOT NULL,
        description TEXT DEFAULT '',
        enabled INTEGER DEFAULT 1,
        created_by TEXT DEFAULT '',
        usage_count INTEGER DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS command_configs (
        name TEXT PRIMARY KEY,
        enabled INTEGER DEFAULT 1,
        admin_only INTEGER DEFAULT 0,
        description TEXT DEFAULT '',
        usage_count INTEGER DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS group_settings (
        jid TEXT PRIMARY KEY,
        welcome_enabled INTEGER DEFAULT 0,
        welcome_text TEXT DEFAULT 'Welcome to the group, @user!',
        antilink_enabled INTEGER DEFAULT 0,
        auto_ai INTEGER DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS activity_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        level TEXT NOT NULL,
        category TEXT NOT NULL,
        jid TEXT DEFAULT '',
        summary TEXT NOT NULL,
        details TEXT DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS usage_stats (
        date TEXT NOT NULL,
        metric TEXT NOT NULL,
        count INTEGER DEFAULT 0,
        PRIMARY KEY (date, metric)
      );
    `);
  }

  #scheduleSave() {
    this.dirty = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushSync();
    }, 350);
  }

  flushSync() {
    if (!this.db) return;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const data = this.db.export();
    const tmpPath = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmpPath, Buffer.from(data));
    fs.renameSync(tmpPath, this.dbPath);
    this.dirty = false;
  }

  close() {
    this.flushSync();
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  #queryAll(sql, params = []) {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params);
      const rows = [];
      while (stmt.step()) {
        rows.push(stmt.getAsObject());
      }
      return rows;
    } finally {
      stmt.free();
    }
  }

  #queryOne(sql, params = []) {
    const rows = this.#queryAll(sql, params);
    return rows[0] || null;
  }

  #exec(sql, params = []) {
    this.db.run(sql, params);
    this.#scheduleSave();
  }

  // --- Settings ---
  getSetting(key, fallback = null) {
    const row = this.#queryOne('SELECT value FROM settings WHERE key = ?', [key]);
    if (!row) return fallback;
    try {
      return JSON.parse(row.value);
    } catch {
      return row.value;
    }
  }

  setSetting(key, value) {
    const now = new Date().toISOString();
    this.#exec(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [key, JSON.stringify(value), now]
    );
  }

  // --- Users ---
  upsertUser({ jid, phone, name = '', role = null }) {
    const now = new Date().toISOString();
    const existing = this.getUser(jid);
    if (!existing) {
      this.#exec(
        `INSERT INTO users (jid, phone, name, role, is_banned, persona, message_count, ai_count, last_seen, created_at)
         VALUES (?, ?, ?, ?, 0, '', 1, 0, ?, ?)`,
        [jid, phone, name, role || 'user', now, now]
      );
      return this.getUser(jid);
    }
    this.#exec(
      `UPDATE users SET
        phone = COALESCE(NULLIF(?, ''), phone),
        name = COALESCE(NULLIF(?, ''), name),
        role = COALESCE(?, role),
        message_count = message_count + 1,
        last_seen = ?
       WHERE jid = ?`,
      [phone, name, role, now, jid]
    );
    return this.getUser(jid);
  }

  getUser(jid) {
    return this.#queryOne('SELECT * FROM users WHERE jid = ?', [jid]);
  }

  listUsers(limit = 200) {
    return this.#queryAll('SELECT * FROM users ORDER BY last_seen DESC LIMIT ?', [limit]);
  }

  setUserBan(jid, banned) {
    this.#exec('UPDATE users SET is_banned = ? WHERE jid = ?', [banned ? 1 : 0, jid]);
  }

  setUserRole(jid, role) {
    this.#exec('UPDATE users SET role = ? WHERE jid = ?', [role, jid]);
  }

  setUserPersona(jid, persona) {
    this.#exec('UPDATE users SET persona = ? WHERE jid = ?', [persona, jid]);
  }

  incrementUserAi(jid) {
    this.#exec('UPDATE users SET ai_count = ai_count + 1 WHERE jid = ?', [jid]);
  }

  // --- Conversation History ---
  appendMessage(jid, role, content) {
    const now = new Date().toISOString();
    this.#exec(
      'INSERT INTO conversations (jid, role, content, created_at) VALUES (?, ?, ?, ?)',
      [jid, role, String(content).slice(0, 12000), now]
    );
  }

  getHistory(jid, limit = 24) {
    const rows = this.#queryAll(
      'SELECT role, content, created_at FROM conversations WHERE jid = ? ORDER BY id DESC LIMIT ?',
      [jid, limit]
    );
    return rows.reverse();
  }

  clearHistory(jid) {
    this.#exec('DELETE FROM conversations WHERE jid = ?', [jid]);
  }

  // --- Notes ---
  addNote(jid, title, content) {
    const now = new Date().toISOString();
    this.#exec(
      'INSERT INTO notes (jid, title, content, created_at) VALUES (?, ?, ?, ?)',
      [jid, title, content, now]
    );
    const row = this.#queryOne('SELECT last_insert_rowid() AS id');
    return row?.id;
  }

  listNotes(jid) {
    return this.#queryAll('SELECT * FROM notes WHERE jid = ? ORDER BY id DESC LIMIT 50', [jid]);
  }

  deleteNote(jid, id) {
    this.#exec('DELETE FROM notes WHERE id = ? AND jid = ?', [id, jid]);
  }

  // --- Todos ---
  addTodo(jid, task) {
    const now = new Date().toISOString();
    this.#exec('INSERT INTO todos (jid, task, done, created_at) VALUES (?, ?, 0, ?)', [jid, task, now]);
    const row = this.#queryOne('SELECT last_insert_rowid() AS id');
    return row?.id;
  }

  listTodos(jid) {
    return this.#queryAll('SELECT * FROM todos WHERE jid = ? ORDER BY done ASC, id DESC LIMIT 50', [jid]);
  }

  toggleTodo(jid, id, done = true) {
    this.#exec('UPDATE todos SET done = ? WHERE id = ? AND jid = ?', [done ? 1 : 0, id, jid]);
  }

  deleteTodo(jid, id) {
    this.#exec('DELETE FROM todos WHERE id = ? AND jid = ?', [id, jid]);
  }

  // --- Reminders ---
  addReminder({ jid, chatJid, message, remindAt }) {
    const now = new Date().toISOString();
    this.#exec(
      'INSERT INTO reminders (jid, chat_jid, message, remind_at, sent, created_at) VALUES (?, ?, ?, ?, 0, ?)',
      [jid, chatJid, message, remindAt, now]
    );
    const row = this.#queryOne('SELECT last_insert_rowid() AS id');
    return row?.id;
  }

  listReminders(jid) {
    return this.#queryAll(
      'SELECT * FROM reminders WHERE jid = ? AND sent = 0 ORDER BY remind_at ASC LIMIT 30',
      [jid]
    );
  }

  getDueReminders(nowIso = new Date().toISOString()) {
    return this.#queryAll(
      'SELECT * FROM reminders WHERE sent = 0 AND remind_at <= ? ORDER BY remind_at ASC',
      [nowIso]
    );
  }

  markReminderSent(id) {
    this.#exec('UPDATE reminders SET sent = 1 WHERE id = ?', [id]);
  }

  deleteReminder(jid, id) {
    this.#exec('DELETE FROM reminders WHERE id = ? AND jid = ?', [id, jid]);
  }

  // --- Custom Commands ---
  upsertCustomCommand({ trigger, response, description = '', createdBy = 'dashboard' }) {
    const now = new Date().toISOString();
    const clean = trigger.toLowerCase().trim();
    this.#exec(
      `INSERT INTO custom_commands (trigger, response, description, enabled, created_by, usage_count, created_at)
       VALUES (?, ?, ?, 1, ?, 0, ?)
       ON CONFLICT(trigger) DO UPDATE SET response = excluded.response, description = excluded.description`,
      [clean, response, description, createdBy, now]
    );
  }

  getCustomCommand(trigger) {
    return this.#queryOne('SELECT * FROM custom_commands WHERE trigger = ?', [trigger.toLowerCase().trim()]);
  }

  listCustomCommands() {
    return this.#queryAll('SELECT * FROM custom_commands ORDER BY trigger ASC');
  }

  toggleCustomCommand(trigger, enabled) {
    this.#exec('UPDATE custom_commands SET enabled = ? WHERE trigger = ?', [enabled ? 1 : 0, trigger.toLowerCase().trim()]);
  }

  incrementCustomCommandUsage(trigger) {
    this.#exec('UPDATE custom_commands SET usage_count = usage_count + 1 WHERE trigger = ?', [trigger.toLowerCase().trim()]);
  }

  deleteCustomCommand(trigger) {
    this.#exec('DELETE FROM custom_commands WHERE trigger = ?', [trigger.toLowerCase().trim()]);
  }

  // --- Built-in Command Configs ---
  syncCommandConfig(name, description = '', defaultAdminOnly = false) {
    this.#exec(
      `INSERT INTO command_configs (name, enabled, admin_only, description, usage_count)
       VALUES (?, 1, ?, ?, 0)
       ON CONFLICT(name) DO UPDATE SET description = excluded.description`,
      [name, defaultAdminOnly ? 1 : 0, description]
    );
  }

  getCommandConfig(name) {
    return this.#queryOne('SELECT * FROM command_configs WHERE name = ?', [name]);
  }

  listCommandConfigs() {
    return this.#queryAll('SELECT * FROM command_configs ORDER BY name ASC');
  }

  updateCommandConfig(name, { enabled, adminOnly }) {
    if (enabled !== undefined) {
      this.#exec('UPDATE command_configs SET enabled = ? WHERE name = ?', [enabled ? 1 : 0, name]);
    }
    if (adminOnly !== undefined) {
      this.#exec('UPDATE command_configs SET admin_only = ? WHERE name = ?', [adminOnly ? 1 : 0, name]);
    }
  }

  incrementCommandUsage(name) {
    this.#exec('UPDATE command_configs SET usage_count = usage_count + 1 WHERE name = ?', [name]);
  }

  // --- Group Settings ---
  getGroupSettings(jid) {
    return (
      this.#queryOne('SELECT * FROM group_settings WHERE jid = ?', [jid]) || {
        jid,
        welcome_enabled: 0,
        welcome_text: 'Welcome to the group, @user!',
        antilink_enabled: 0,
        auto_ai: 0,
      }
    );
  }

  updateGroupSettings(jid, patch) {
    const cur = this.getGroupSettings(jid);
    const next = {
      welcome_enabled: patch.welcomeEnabled !== undefined ? (patch.welcomeEnabled ? 1 : 0) : cur.welcome_enabled,
      welcome_text: patch.welcomeText !== undefined ? String(patch.welcomeText) : cur.welcome_text,
      antilink_enabled: patch.antilinkEnabled !== undefined ? (patch.antilinkEnabled ? 1 : 0) : cur.antilink_enabled,
      auto_ai: patch.autoAi !== undefined ? (patch.autoAi ? 1 : 0) : cur.auto_ai,
    };
    this.#exec(
      `INSERT INTO group_settings (jid, welcome_enabled, welcome_text, antilink_enabled, auto_ai)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(jid) DO UPDATE SET
         welcome_enabled = excluded.welcome_enabled,
         welcome_text = excluded.welcome_text,
         antilink_enabled = excluded.antilink_enabled,
         auto_ai = excluded.auto_ai`,
      [jid, next.welcome_enabled, next.welcome_text, next.antilink_enabled, next.auto_ai]
    );
    return this.getGroupSettings(jid);
  }

  // --- Activity Logs & Usage Stats ---
  logActivity(level, category, summary, { jid = '', details = '' } = {}) {
    const now = new Date().toISOString();
    this.#exec(
      'INSERT INTO activity_logs (level, category, jid, summary, details, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [level, category, jid, String(summary).slice(0, 500), String(details).slice(0, 2000), now]
    );
  }

  getActivityLogs(limit = 100) {
    return this.#queryAll('SELECT * FROM activity_logs ORDER BY id DESC LIMIT ?', [limit]);
  }

  incrementMetric(metric, delta = 1) {
    const date = new Date().toISOString().slice(0, 10);
    this.#exec(
      `INSERT INTO usage_stats (date, metric, count) VALUES (?, ?, ?)
       ON CONFLICT(date, metric) DO UPDATE SET count = count + excluded.count`,
      [date, metric, delta]
    );
  }

  getStatsSummary() {
    const today = new Date().toISOString().slice(0, 10);
    const todayRows = this.#queryAll('SELECT metric, count FROM usage_stats WHERE date = ?', [today]);
    const totalRows = this.#queryAll('SELECT metric, SUM(count) AS total FROM usage_stats GROUP BY metric');
    const dailyRows = this.#queryAll(
      'SELECT date, SUM(count) AS total FROM usage_stats GROUP BY date ORDER BY date DESC LIMIT 14'
    );
    const userCount = this.#queryOne('SELECT COUNT(*) AS cnt FROM users')?.cnt || 0;
    const reminderCount = this.#queryOne('SELECT COUNT(*) AS cnt FROM reminders WHERE sent = 0')?.cnt || 0;

    return {
      today: Object.fromEntries(todayRows.map((r) => [r.metric, r.count])),
      totals: Object.fromEntries(totalRows.map((r) => [r.metric, r.total])),
      daily: dailyRows.reverse(),
      userCount,
      pendingReminders: reminderCount,
    };
  }
}
