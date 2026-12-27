import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import {
    Collection,
    Events,
    MessageFlags,
    PermissionsBitField,
    PermissionFlagsBits,
    type ChatInputCommandInteraction,
    type Interaction,
} from 'discord.js';
import { authorizeCommand } from '../src/auth/commands.js';
import { createBot } from '../src/bot.js';
import { commands } from '../src/commands/index.js';
import { loadCommandAccessConfig } from '../src/config.js';

const access = { guildId: '123456789012345678', adminRoleId: '234567890123456789' };

function interaction(overrides = {}) {
    const replies: { content: string; flags: number }[] = [];
    const value = {
        inGuild: () => true,
        guildId: access.guildId,
        member: { roles: [access.adminRoleId] },
        reply: async (payload: { content: string; flags: number }) => {
            replies.push(payload);
        },
        ...overrides,
    } as unknown as ChatInputCommandInteraction;
    return { value, replies };
}

test('command access requires valid configured guild and admin role IDs', () => {
    assert.deepEqual(loadCommandAccessConfig({ GUILD_ID: access.guildId, ADMIN_ROLE_ID: access.adminRoleId }), access);
    assert.throws(() => loadCommandAccessConfig({ GUILD_ID: access.guildId }), /ADMIN_ROLE_ID/);
    assert.throws(() => loadCommandAccessConfig({ GUILD_ID: access.guildId, ADMIN_ROLE_ID: 'admin' }), /ADMIN_ROLE_ID/);
    assert.throws(
        () => loadCommandAccessConfig({ GUILD_ID: access.guildId, ADMIN_ROLE_ID: access.guildId }),
        /@everyone/,
    );
});

test('exact admin role is accepted for cached and raw Discord members', async () => {
    for (const roles of [[access.adminRoleId], { cache: new Collection([[access.adminRoleId, {}]]) }]) {
        const { value, replies } = interaction({ member: { roles } });
        assert.equal(await authorizeCommand(value, access), true);
        assert.equal(replies.length, 0);
    }
});

test('denies DMs, other servers, absent members, and administrators without the exact role', async () => {
    for (const overrides of [
        { inGuild: () => false },
        { guildId: '345678901234567890' },
        { member: null },
        { member: { roles: [] } },
        {
            member: { roles: ['345678901234567890'] },
            memberPermissions: new PermissionsBitField(PermissionFlagsBits.Administrator),
        },
        { member: { roles: { cache: new Collection() } } },
    ]) {
        const { value, replies } = interaction(overrides);
        assert.equal(await authorizeCommand(value, access), false);
        assert.equal(replies.length, 1);
        assert.equal(replies[0]?.flags, MessageFlags.Ephemeral);
    }
});

test('admin commands are disabled by default and protected at dispatch, including status', async context => {
    const client = createBot(access);
    try {
        for (const command of commands.filter(command => command.access === 'admin')) {
            assert.equal(command.data.toJSON().default_member_permissions, '0');
            const execute = context.mock.method(command, 'execute', async () => {});
            const { value } = interaction({
                member: { roles: [] },
                isChatInputCommand: () => true,
                commandName: command.data.name,
            });
            client.emit(Events.InteractionCreate, value as Interaction);
            await setImmediate();
            assert.equal(execute.mock.callCount(), 0);
            const authorized = interaction({ isChatInputCommand: () => true, commandName: command.data.name });
            client.emit(Events.InteractionCreate, authorized.value as Interaction);
            await setImmediate();
            assert.equal(execute.mock.callCount(), 1);
        }
    } finally {
        await client.destroy();
    }
});

test('public commands allow ordinary members but reject DMs and other servers at dispatch', async context => {
    const client = createBot(access);
    try {
        for (const name of ['schedule', 'info']) {
            const command = commands.find(command => command.data.name === name)!;
            assert.equal(command.data.toJSON().default_member_permissions, undefined);
            const execute = context.mock.method(command, 'execute', async () => {});
            for (const overrides of [{}, { inGuild: () => false }, { guildId: '345678901234567890' }]) {
                const { value } = interaction({
                    member: { roles: [] },
                    isChatInputCommand: () => true,
                    commandName: name,
                    ...overrides,
                });
                client.emit(Events.InteractionCreate, value as Interaction);
                await setImmediate();
                assert.equal(execute.mock.callCount(), 1);
            }
        }
    } finally {
        await client.destroy();
    }
});

test('only members of the exact guild leader role can use /reminders', async context => {
    const leaderRoleId = '345678901234567890';
    const settings = loadCommandAccessConfig({
        GUILD_ID: access.guildId,
        ADMIN_ROLE_ID: access.adminRoleId,
        GUILD_LEADER_ROLE_ID: leaderRoleId,
    });
    const client = createBot(settings);
    try {
        const command = commands.find(entry => entry.data.name === 'reminders')!;
        const execute = context.mock.method(command, 'execute', async () => {});
        for (const overrides of [
            { member: { roles: [access.adminRoleId] } },
            { member: { roles: [] } },
            { member: { roles: [leaderRoleId] }, inGuild: () => false },
            { member: { roles: [leaderRoleId] }, guildId: 'other' },
        ]) {
            const request = interaction({ ...overrides, isChatInputCommand: () => true, commandName: 'reminders' });
            client.emit(Events.InteractionCreate, request.value as Interaction);
            await setImmediate();
            assert.equal(request.replies[0]?.flags, MessageFlags.Ephemeral);
        }
        assert.equal(execute.mock.callCount(), 0);
        for (const roles of [[leaderRoleId], { cache: new Collection([[leaderRoleId, {}]]) }]) {
            const request = interaction({
                member: { roles },
                isChatInputCommand: () => true,
                commandName: 'reminders',
            });
            client.emit(Events.InteractionCreate, request.value as Interaction);
            await setImmediate();
        }
        assert.equal(execute.mock.callCount(), 2);
    } finally {
        await client.destroy();
    }
});
