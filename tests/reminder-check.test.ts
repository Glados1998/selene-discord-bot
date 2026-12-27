import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MessageFlags, type ChatInputCommandInteraction, type InteractionEditReplyOptions } from 'discord.js';
import { reminderCheck } from '../src/commands/reminder-check.js';
import { reactionStore } from '../src/reminders/reaction-store.js';
import { config, fixture } from './reminder-fixture.js';

test('admin roster check counts preferences separately from cycle choices and never sends', async context => {
    const { client, payloads } = fixture();
    const original = process.env;
    process.env = {
        ...original,
        GUILD_ID: config.guildId,
        GUILD_LEADER_ROLE_ID: config.roleId,
        REMINDERS_ENABLED: 'true',
        MONDAY_REMINDER_TIME: '20:15',
    };
    context.after(() => {
        process.env = original;
    });
    context.mock.method(reactionStore, 'remindersEnabled', async (_guild: string, user: string) => user === 'leader');
    const choices = context.mock.method(reactionStore, 'choice', async () => 'snoozed');
    const replies: InteractionEditReplyOptions[] = [];
    const interaction = {
        client,
        guildId: config.guildId,
        deferReply: async (data: unknown) => assert.deepEqual(data, { flags: MessageFlags.Ephemeral }),
        editReply: async (data: InteractionEditReplyOptions) => {
            replies.push(data);
        },
    } as unknown as ChatInputCommandInteraction;
    await reminderCheck.execute(interaction);
    process.env.REMINDERS_ENABLED = 'false';
    await reminderCheck.execute(interaction);
    assert.match(replies[0]!.content!, /2 human, 1 with DMs on, 1 opted out/);
    assert.match(replies[0]!.content!, /Monday 20:15/);
    assert.match(replies[1]!.content!, /Automatic reminders are disabled/);
    assert.deepEqual(replies[0]!.allowedMentions, { parse: [] });
    assert.equal(choices.mock.callCount(), 0);
    assert.equal(payloads.length, 0);
});
