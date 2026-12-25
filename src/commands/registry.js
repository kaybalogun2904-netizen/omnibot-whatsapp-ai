import { registerAdminCommands } from './adminCommands.js';
import { registerAiCommands } from './aiCommands.js';
import { registerProductivityCommands } from './productivityCommands.js';
import { registerToolCommands } from './toolCommands.js';

const URL_REGEX = /(https?:\/\/[^\s]+|chat\.whatsapp\.com\/[A-Za-z0-9]+)/i;

export class CommandRegistry {
  constructor(services) {
    this.services = services;
    this.commands = new Map();
    this.aliases = new Map();

    const register = (def) => {
      const name = def.name.toLowerCase();
      this.commands.set(name, def);
      for (const alias of def.aliases || []) {
        this.aliases.set(alias.toLowerCase(), name);
      }
      this.services.db?.syncCommandConfig(name, def.description, Boolean(def.adminOnly));
    };

    registerAdminCommands(register);
    registerAiCommands(register);
    registerToolCommands(register);
    registerProductivityCommands(register);
  }

  findCommand(nameOrAlias) {
    const key = String(nameOrAlias || '').toLowerCase();
    const canonical = this.aliases.get(key) || key;
    return this.commands.get(canonical) || null;
  }

  listBuiltIn() {
    return Array.from(this.commands.values());
  }

  isAdmin(phone) {
    const { configManager, db } = this.services;
    if (configManager.base.adminNumbers.includes(phone)) return true;
    const user = db.getUser(`${phone}@s.whatsapp.net`);
    return user?.role === 'admin';
  }

  async handleMessage(ctx) {
    const { db, configManager, rateLimiter, logger, gemini } = this.services;

    if (!ctx.senderJid || ctx.senderJid === 'status@broadcast') return;
    if (ctx.isFromMe && !configManager.features.respondToSelf) return;

    const userRole = this.isAdmin(ctx.senderPhone) ? 'admin' : null;
    const user = db.upsertUser({
      jid: ctx.senderJid,
      phone: ctx.senderPhone,
      name: ctx.senderName || '',
      role: userRole,
    });
    db.incrementMetric('messages_in');

    if (user?.is_banned) {
      logger.debug('commands', `Ignored message from banned user ${ctx.senderPhone}`);
      return;
    }

    const body = (ctx.text || '').trim();
    const prefix = configManager.runtime.prefix;

    // Group antilink check (non-admins posting links)
    if (ctx.isGroup && configManager.features.groupAssistant) {
      const gs = db.getGroupSettings(ctx.chatJid);
      if (gs.antilink_enabled && URL_REGEX.test(body) && !this.isAdmin(ctx.senderPhone)) {
        await ctx.replyText(`@${ctx.senderPhone} Links are disabled in this group.`, {
          mentions: [ctx.senderJid],
        });
        return;
      }
    }

    const startsWithPrefix = body.startsWith(prefix);

    // Handle media without prefix in DMs when autoAiDm is enabled, or handle natural DM chat
    if (!startsWithPrefix) {
      const groupSettings = ctx.isGroup ? db.getGroupSettings(ctx.chatJid) : null;
      const allowAutoAi =
        configManager.features.ai &&
        ((!ctx.isGroup && configManager.features.autoAiDm) || (ctx.isGroup && groupSettings?.auto_ai));

      if (!allowAutoAi || (!body && !ctx.media)) {
        return;
      }

      const limit = rateLimiter.check(ctx.senderJid);
      if (!limit.allowed) {
        return ctx.replyText(`Rate limit reached. Try again in ${limit.retryAfterSec}s.`);
      }

      try {
        const aiCmd = this.findCommand('ai');
        await aiCmd.handler(ctx, body ? body.split(/\s+/) : [], {
          ...this.services,
          registry: this,
        });
      } catch (err) {
        logger.error('commands', `Auto-AI error: ${err.message}`);
        await ctx.replyText(`AI error: ${err.message}`);
      }
      return;
    }

    // Parse prefixed command
    const rawWithoutPrefix = body.slice(prefix.length).trim();
    if (!rawWithoutPrefix) return;
    const parts = rawWithoutPrefix.split(/\s+/);
    const trigger = parts[0].toLowerCase();
    const args = parts.slice(1);

    const limit = rateLimiter.check(ctx.senderJid);
    if (!limit.allowed) {
      return ctx.replyText(`Slow down — rate limit reached. Try again in ${limit.retryAfterSec}s.`);
    }

    const builtIn = this.findCommand(trigger);
    if (builtIn) {
      const cmdCfg = db.getCommandConfig(builtIn.name);
      if (cmdCfg && !cmdCfg.enabled) {
        return ctx.replyText(`Command \`${prefix}${builtIn.name}\` is currently disabled.`);
      }
      if (builtIn.featureKey && !configManager.features[builtIn.featureKey]) {
        return ctx.replyText(`This feature (${builtIn.featureKey}) is disabled in dashboard settings.`);
      }
      const needsAdmin = Boolean(builtIn.adminOnly || cmdCfg?.admin_only);
      if (needsAdmin && !this.isAdmin(ctx.senderPhone)) {
        return ctx.replyText('This command requires admin permissions.');
      }

      try {
        db.incrementCommandUsage(builtIn.name);
        db.incrementMetric('commands_run');
        db.logActivity('info', 'command', `${ctx.senderPhone} ran ${prefix}${builtIn.name}`, {
          jid: ctx.senderJid,
          details: args.join(' ').slice(0, 200),
        });
        await builtIn.handler(ctx, args, { ...this.services, registry: this });
      } catch (err) {
        logger.error('commands', `Error executing ${builtIn.name}: ${err.message}`);
        db.logActivity('error', 'command', `${builtIn.name} failed: ${err.message}`, {
          jid: ctx.senderJid,
        });
        await ctx.replyText(`Error: ${err.message}`);
      }
      return;
    }

    // Check custom commands
    if (configManager.features.customCommands) {
      const custom = db.getCustomCommand(trigger);
      if (custom && custom.enabled) {
        db.incrementCustomCommandUsage(trigger);
        db.incrementMetric('commands_run');
        const expanded = custom.response
          .replace(/\{user\}/gi, ctx.senderName || ctx.senderPhone)
          .replace(/\{args\}/gi, args.join(' '));
        await ctx.replyText(expanded);
        return;
      }
    }

    // If unknown command, give gentle hint
    if (gemini.isConfigured()) {
      await ctx.replyText(
        `Unknown command \`${prefix}${trigger}\`. Send \`${prefix}help\` for commands or \`${prefix}ai <prompt>\` to chat.`
      );
    }
  }
}
