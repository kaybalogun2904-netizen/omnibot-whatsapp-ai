export function registerAdminCommands(register) {
  register({
    name: 'help',
    aliases: ['menu', 'commands'],
    category: 'General',
    description: 'Show all available commands and usage.',
    usage: 'help [command]',
    handler: async (ctx, args, { registry, configManager, db }) => {
      const prefix = configManager.runtime.prefix;
      const target = args[0]?.toLowerCase();
      if (target) {
        const cmd = registry.findCommand(target);
        if (!cmd) return ctx.replyText(`Command "${target}" not found.`);
        return ctx.replyText(
          `*${prefix}${cmd.name}*\n${cmd.description}\nUsage: ${prefix}${cmd.usage}${
            cmd.aliases?.length ? `\nAliases: ${cmd.aliases.map((a) => prefix + a).join(', ')}` : ''
          }`
        );
      }

      const grouped = new Map();
      for (const cmd of registry.listBuiltIn()) {
        const cfg = db.getCommandConfig(cmd.name);
        if (cfg && !cfg.enabled) continue;
        if (cmd.featureKey && !configManager.features[cmd.featureKey]) continue;
        if (!grouped.has(cmd.category)) grouped.set(cmd.category, []);
        grouped.get(cmd.category).push(`• *${prefix}${cmd.name}* — ${cmd.description}`);
      }

      const sections = [];
      for (const [cat, items] of grouped.entries()) {
        sections.push(`*${cat}*\n${items.join('\n')}`);
      }

      const customs = db.listCustomCommands().filter((c) => c.enabled);
      if (customs.length && configManager.features.customCommands) {
        sections.push(
          `*Custom*\n${customs.map((c) => `• *${prefix}${c.trigger}*`).join(', ')}`
        );
      }

      return ctx.replyText(
        `*${configManager.runtime.botName} Command Menu*\nPrefix: \`${prefix}\`\n\n${sections.join('\n\n')}`
      );
    },
  });

  register({
    name: 'ping',
    aliases: ['alive'],
    category: 'General',
    description: 'Check bot latency and uptime.',
    usage: 'ping',
    handler: async (ctx, _args, { configManager }) => {
      const uptimeSec = Math.floor(process.uptime());
      const memMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
      return ctx.replyText(
        `*${configManager.runtime.botName}* is online!\nUptime: ${uptimeSec}s | RAM: ${memMb} MB`
      );
    },
  });

  register({
    name: 'status',
    aliases: ['stats'],
    category: 'General',
    description: 'Show runtime diagnostics and usage statistics.',
    usage: 'status',
    handler: async (ctx, _args, { db, gemini, configManager, transport }) => {
      const stats = db.getStatsSummary();
      const memMb = Math.round(process.memoryUsage().rss / 1024 / 1024);
      const waState = transport?.getStatus?.()?.state || 'unknown';
      return ctx.replyText(
        `*${configManager.runtime.botName} Status*\nWhatsApp: ${waState}\nGemini AI: ${
          gemini.isConfigured() ? configManager.aiSettings.model : 'Not configured'
        }\nUsers: ${stats.userCount} | Pending Reminders: ${stats.pendingReminders}\nMessages Today: ${
          stats.today.messages_in || 0
        } | AI Calls Today: ${stats.today.ai_requests || 0}\nMemory RSS: ${memMb} MB | Uptime: ${Math.floor(
          process.uptime()
        )}s`
      );
    },
  });

  register({
    name: 'group',
    aliases: ['grp'],
    category: 'Group',
    featureKey: 'groupAssistant',
    description: 'Configure group welcome messages, antilink, auto-AI, or tag everyone.',
    usage: 'group <welcome|antilink|autoai> <on|off> | group tagall [msg]',
    handler: async (ctx, args, { db, configManager }) => {
      if (!ctx.isGroup) {
        return ctx.replyText('This command can only be used inside a WhatsApp group.');
      }

      const sub = args[0]?.toLowerCase();
      if (!sub || sub === 'info') {
        const gs = db.getGroupSettings(ctx.chatJid);
        return ctx.replyText(
          `*Group Assistant Settings*\nWelcome: ${gs.welcome_enabled ? 'ON' : 'OFF'}\nAnti-Link: ${
            gs.antilink_enabled ? 'ON' : 'OFF'
          }\nAuto-AI: ${gs.auto_ai ? 'ON' : 'OFF'}`
        );
      }

      if (sub === 'tagall') {
        const meta = await ctx.getGroupMeta?.();
        if (!meta?.participants?.length) {
          return ctx.replyText('Could not fetch group participants.');
        }
        const message = args.slice(1).join(' ').trim() || 'Attention everyone!';
        const mentions = meta.participants.map((p) => p.id);
        const text = `${message}\n\n${mentions.map((id) => `@${id.split('@')[0]}`).join(' ')}`;
        return ctx.replyText(text, { mentions });
      }

      const val = args[1]?.toLowerCase();
      const flag = val === 'on' || val === 'true' || val === '1';
      if (val !== 'on' && val !== 'off' && val !== 'true' && val !== 'false') {
        return ctx.replyText(`Usage: ${configManager.runtime.prefix}group <welcome|antilink|autoai> <on|off>`);
      }

      if (sub === 'welcome') {
        const welcomeText = args.slice(2).join(' ').trim();
        db.updateGroupSettings(ctx.chatJid, {
          welcomeEnabled: flag,
          ...(welcomeText ? { welcomeText } : {}),
        });
        return ctx.replyText(`Group welcome messages turned *${flag ? 'ON' : 'OFF'}*.`);
      }
      if (sub === 'antilink') {
        db.updateGroupSettings(ctx.chatJid, { antilinkEnabled: flag });
        return ctx.replyText(`Group anti-link guard turned *${flag ? 'ON' : 'OFF'}*.`);
      }
      if (sub === 'autoai') {
        db.updateGroupSettings(ctx.chatJid, { autoAi: flag });
        return ctx.replyText(`Group auto-AI mode turned *${flag ? 'ON' : 'OFF'}*.`);
      }

      return ctx.replyText('Unknown subcommand. Use welcome, antilink, autoai, or tagall.');
    },
  });

  register({
    name: 'ban',
    category: 'Admin',
    adminOnly: true,
    description: 'Ban a user phone number from using the bot.',
    usage: 'ban <phone_digits>',
    handler: async (ctx, args, { db }) => {
      const phone = (args[0] || '').replace(/[^\d]/g, '');
      if (!phone) return ctx.replyText('Provide the phone number digits to ban.');
      const targetJid = `${phone}@s.whatsapp.net`;
      db.upsertUser({ jid: targetJid, phone });
      db.setUserBan(targetJid, true);
      return ctx.replyText(`User ${phone} has been banned.`);
    },
  });

  register({
    name: 'unban',
    category: 'Admin',
    adminOnly: true,
    description: 'Unban a previously banned user.',
    usage: 'unban <phone_digits>',
    handler: async (ctx, args, { db }) => {
      const phone = (args[0] || '').replace(/[^\d]/g, '');
      if (!phone) return ctx.replyText('Provide the phone number digits to unban.');
      const targetJid = `${phone}@s.whatsapp.net`;
      db.setUserBan(targetJid, false);
      return ctx.replyText(`User ${phone} has been unbanned.`);
    },
  });
}
