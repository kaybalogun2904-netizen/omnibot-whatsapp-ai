export class Scheduler {
  constructor({ db, rateLimiter, logger, getTransport }) {
    this.db = db;
    this.rateLimiter = rateLimiter;
    this.logger = logger;
    this.getTransport = getTransport;
    this.timer = null;
    this.tickCount = 0;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.#tick().catch((err) => {
        this.logger.error('scheduler', `Tick error: ${err.message}`);
      });
    }, 15_000);
    this.timer.unref?.();
    this.logger.info('scheduler', 'Reminder & maintenance scheduler started (15s interval)');
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async #tick() {
    this.tickCount += 1;

    // 1. Dispatch due reminders when WhatsApp is connected
    const transport = this.getTransport?.();
    const status = transport?.getStatus?.();
    if (transport && status?.state === 'connected') {
      const due = this.db.getDueReminders(new Date().toISOString());
      for (const rem of due) {
        try {
          await transport.sendText(
            rem.chat_jid,
            `*Reminder*\n${rem.message}\n_(Scheduled for ${rem.remind_at.replace('T', ' ').slice(0, 16)} UTC)_`
          );
          this.db.markReminderSent(rem.id);
          this.db.logActivity('info', 'reminder', `Dispatched reminder #${rem.id}`, {
            jid: rem.jid,
          });
        } catch (err) {
          this.logger.warn('scheduler', `Failed sending reminder #${rem.id}: ${err.message}`);
        }
      }
    }

    // 2. Periodically prune rate limiter & flush DB
    if (this.tickCount % 4 === 0) {
      this.rateLimiter.prune();
      this.db.flushSync();
    }
  }
}
