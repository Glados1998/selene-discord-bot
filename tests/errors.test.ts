import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Events, type ChatInputCommandInteraction, type Interaction, type ClientEvents } from 'discord.js';
import { createBot } from '../src/bot.js';
import { reminderCheck } from '../src/commands/reminder-check.js';
import { describeError } from '../src/errors.js';
import { reactionStore } from '../src/reminders/reaction-store.js';
import { config } from './reminder-fixture.js';

const url = 'https://discord.com/api/v10/interactions/123/private-token/callback';
const discordError = Object.assign(new Error('POST ' + url), {
    url,
    code: 10062,
    status: 404,
    name: 'private-name',
    requestBody: { json: { content: 'private-body' } },
    cause: new Error('private-cause'),
});

test('only known diagnostic fields reach logs, even for nested Discord errors', async context => {
    const errors = context.mock.method(console, 'error', () => {});
    const client = createBot({ guildId: config.guildId, adminRoleId: config.roleId });
    context.after(() => client.destroy());
    client.emit(Events.Error, discordError);
    client.emit(Events.InteractionCreate, {
        isChatInputCommand: () => true,
        commandName: 'status',
        guildId: config.guildId,
        inGuild: () => true,
        member: { roles: [config.roleId] },
        deferReply: async () => {
            throw discordError;
        },
    } as unknown as Interaction);
    await setImmediate();
    assert.deepEqual(
        errors.mock.calls.map(call => call.arguments),
        [['Discord client error: HTTP 404, code 10062'], ['Command /status failed: HTTP 404, code 10062']],
    );
    assert.equal(describeError({ name: url, status: url, code: url }), 'Unknown error');
    assert.equal(describeError(url), 'Unknown error');
    assert.equal(describeError(Object.assign(new Error(url), { code: 'ENOSPC' })), 'code ENOSPC');
});

test('the private admin diagnostic never echoes a Discord request', async context => {
    context.mock.method(console, 'error', () => {});
    const original = process.env;
    process.env = { ...original, GUILD_ID: config.guildId, GUILD_LEADER_ROLE_ID: config.roleId };
    context.after(() => {
        process.env = original;
    });
    let reply = '';
    await reminderCheck.execute({
        guildId: config.guildId,
        client: {
            guilds: {
                fetch: async () => {
                    throw discordError;
                },
            },
        },
        deferReply: async () => {},
        editReply: async (data: { content: string }) => {
            reply = data.content;
        },
    } as unknown as ChatInputCommandInteraction);
    assert.match(reply, /HTTP 404, code 10062/);
    assert.doesNotMatch(reply, /private|discord\.com/);
});

test('Discord reaction listeners report storage failures without leaking request details', async context => {
    const client = createBot({ guildId: config.guildId, adminRoleId: config.roleId });
    context.after(() => client.destroy());
    const errors = context.mock.method(console, 'error', () => {});
    context.mock.method(reactionStore, 'message', async () => {
        throw discordError;
    });
    const event = [
        { client, message: { id: 'test', guildId: null }, emoji: { name: '✅' } },
        { id: 'leader', bot: false },
        { type: 0, burst: false },
    ] as unknown as ClientEvents['messageReactionAdd'];
    client.emit(Events.MessageReactionAdd, ...event);
    client.emit(Events.MessageReactionRemove, ...event);
    await setImmediate();
    assert.deepEqual(
        errors.mock.calls.map(call => call.arguments),
        [
            ['Reminder reaction could not be processed or acknowledged: HTTP 404, code 10062'],
            ['Reminder reaction removal could not be processed or acknowledged: HTTP 404, code 10062'],
        ],
    );
});
