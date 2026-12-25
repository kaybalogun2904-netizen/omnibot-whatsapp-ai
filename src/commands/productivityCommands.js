export function parseReminderDelay(token) {
  const match = String(token || '').trim().match(/^(\d+)(s|m|h|d)$/i);
  if (!match) return null;
  const val = Number(match[1]);
  const unit = match[2].toLowerCase();
  const mult = unit === 's' ? 1000 : unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000;
  return Date.now() + val * mult;
}

export function registerProductivityCommands(register) {
  register({
    name: 'remind',
    aliases: ['reminder', 'alarm'],
    category: 'Productivity',
    featureKey: 'reminders',
    description: 'Set, list, or delete persistent reminders.',
    usage: 'remind <10m|2h|1d> <message> | remind list | remind del <id>',
    handler: async (ctx, args, { db, configManager }) => {
      const sub = args[0]?.toLowerCase();
      if (!sub || sub === 'list') {
        const list = db.listReminders(ctx.senderJid);
        if (!list.length) {
          return ctx.replyText(
            `No active reminders.\nSet one with: ${configManager.runtime.prefix}remind 15m Check oven`
          );
        }
        const lines = list.map((r) => `• #${r.id} [${r.remind_at.replace('T', ' ').slice(0, 16)} UTC] — ${r.message}`);
        return ctx.replyText(`*Your Reminders*\n\n${lines.join('\n')}`);
      }

      if (sub === 'del' || sub === 'delete' || sub === 'rm') {
        const id = Number(args[1]);
        if (!Number.isFinite(id)) return ctx.replyText('Provide reminder ID to delete.');
        db.deleteReminder(ctx.senderJid, id);
        return ctx.replyText(`Reminder #${id} removed.`);
      }

      const targetMs = parseReminderDelay(args[0]);
      const message = args.slice(1).join(' ').trim();
      if (!targetMs || !message) {
        return ctx.replyText(
          `Usage: ${configManager.runtime.prefix}remind <10m|2h|1d> <message>`
        );
      }

      const remindAt = new Date(targetMs).toISOString();
      const id = db.addReminder({
        jid: ctx.senderJid,
        chatJid: ctx.chatJid,
        message,
        remindAt,
      });
      return ctx.replyText(`Reminder #${id} scheduled for ${remindAt.replace('T', ' ').slice(0, 16)} UTC:\n"${message}"`);
    },
  });

  register({
    name: 'note',
    aliases: ['notes'],
    category: 'Productivity',
    featureKey: 'notes',
    description: 'Save, view, or delete personal notes.',
    usage: 'note add <text> | note list | note del <id>',
    handler: async (ctx, args, { db, configManager }) => {
      const sub = (args[0] || 'list').toLowerCase();
      if (sub === 'list') {
        const notes = db.listNotes(ctx.senderJid);
        if (!notes.length) {
          return ctx.replyText(`No notes yet. Add one: ${configManager.runtime.prefix}note add Buy coffee`);
        }
        const lines = notes.map((n) => `• #${n.id}: ${n.content}`);
        return ctx.replyText(`*Your Notes*\n\n${lines.join('\n')}`);
      }
      if (sub === 'add') {
        const content = args.slice(1).join(' ').trim();
        if (!content) return ctx.replyText(`Usage: ${configManager.runtime.prefix}note add <text>`);
        const id = db.addNote(ctx.senderJid, '', content);
        return ctx.replyText(`Saved note #${id}.`);
      }
      if (sub === 'del' || sub === 'delete' || sub === 'rm') {
        const id = Number(args[1]);
        if (!Number.isFinite(id)) return ctx.replyText('Provide note ID to delete.');
        db.deleteNote(ctx.senderJid, id);
        return ctx.replyText(`Deleted note #${id}.`);
      }

      // Shorthand: !note <text> adds directly
      const content = args.join(' ').trim();
      const id = db.addNote(ctx.senderJid, '', content);
      return ctx.replyText(`Saved note #${id}.`);
    },
  });

  register({
    name: 'todo',
    aliases: ['task', 'tasks'],
    category: 'Productivity',
    featureKey: 'todos',
    description: 'Manage your persistent to-do list.',
    usage: 'todo add <task> | todo list | todo done <id> | todo del <id>',
    handler: async (ctx, args, { db, configManager }) => {
      const sub = (args[0] || 'list').toLowerCase();
      if (sub === 'list') {
        const todos = db.listTodos(ctx.senderJid);
        if (!todos.length) {
          return ctx.replyText(`Your to-do list is empty. Add one: ${configManager.runtime.prefix}todo add Finish report`);
        }
        const lines = todos.map((t) => `${t.done ? '[x]' : '[ ]'} #${t.id}: ${t.task}`);
        return ctx.replyText(`*To-Do List*\n\n${lines.join('\n')}`);
      }
      if (sub === 'add') {
        const task = args.slice(1).join(' ').trim();
        if (!task) return ctx.replyText(`Usage: ${configManager.runtime.prefix}todo add <task>`);
        const id = db.addTodo(ctx.senderJid, task);
        return ctx.replyText(`Added task #${id}: ${task}`);
      }
      if (sub === 'done' || sub === 'check') {
        const id = Number(args[1]);
        if (!Number.isFinite(id)) return ctx.replyText('Provide task ID.');
        db.toggleTodo(ctx.senderJid, id, true);
        return ctx.replyText(`Marked task #${id} as done.`);
      }
      if (sub === 'del' || sub === 'delete' || sub === 'rm') {
        const id = Number(args[1]);
        if (!Number.isFinite(id)) return ctx.replyText('Provide task ID.');
        db.deleteTodo(ctx.senderJid, id);
        return ctx.replyText(`Deleted task #${id}.`);
      }

      const task = args.join(' ').trim();
      const id = db.addTodo(ctx.senderJid, task);
      return ctx.replyText(`Added task #${id}: ${task}`);
    },
  });

  register({
    name: 'cmd',
    aliases: ['customcmd'],
    category: 'Productivity',
    featureKey: 'customCommands',
    description: 'Create, list, or delete custom text commands.',
    usage: 'cmd add <trigger> | <response> | cmd list | cmd del <trigger>',
    handler: async (ctx, args, { db, configManager }) => {
      const sub = (args[0] || 'list').toLowerCase();
      if (sub === 'list') {
        const list = db.listCustomCommands();
        if (!list.length) {
          return ctx.replyText(
            `No custom commands yet. Add one:\n${configManager.runtime.prefix}cmd add rules | Be respectful and no spam!`
          );
        }
        const lines = list.map(
          (c) => `• *${configManager.runtime.prefix}${c.trigger}* ${c.enabled ? '' : '[disabled]'} (${c.usage_count} uses)`
        );
        return ctx.replyText(`*Custom Commands*\n\n${lines.join('\n')}`);
      }

      if (sub === 'add') {
        const rest = args.slice(1).join(' ');
        const pipeIdx = rest.indexOf('|');
        if (pipeIdx === -1) {
          return ctx.replyText(`Usage: ${configManager.runtime.prefix}cmd add <trigger> | <response>`);
        }
        const trigger = rest.slice(0, pipeIdx).trim().toLowerCase().replace(/\s+/g, '-');
        const response = rest.slice(pipeIdx + 1).trim();
        if (!trigger || !response) {
          return ctx.replyText('Both trigger and response are required.');
        }
        db.upsertCustomCommand({ trigger, response, createdBy: ctx.senderPhone });
        return ctx.replyText(`Custom command *${configManager.runtime.prefix}${trigger}* saved.`);
      }

      if (sub === 'del' || sub === 'delete' || sub === 'rm') {
        const trigger = args[1]?.toLowerCase().trim();
        if (!trigger) return ctx.replyText('Provide the custom command trigger to delete.');
        db.deleteCustomCommand(trigger);
        return ctx.replyText(`Custom command *${trigger}* deleted.`);
      }

      return ctx.replyText(`Usage: ${configManager.runtime.prefix}cmd <list|add|del>`);
    },
  });
}
