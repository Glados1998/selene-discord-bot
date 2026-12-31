import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadReminderConfig } from '../src/config.js';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { resolvePreparationTarget, resolveReminderTarget } from '../src/reminders/target.js';

import { config, channelConfig, fixture } from './reminder-fixture.js';
test('DM config requires guild and role, without a channel', () => {
    assert.deepEqual(loadReminderConfig({ GUILD_ID: config.guildId, GUILD_LEADER_ROLE_ID: config.roleId }), config);
    assert.throws(() => loadReminderConfig({ GUILD_ID: config.guildId }), /GUILD_LEADER_ROLE_ID/);
});
test('fresh roster includes only human leaders and rejects invalid or empty targets', async () => {
    assert.deepEqual(
        [...(await resolveReminderTarget(fixture().client, config)).leaders.keys()],
        ['leader', 'blocked'],
    );
    for (const role of [null, config.guildId])
        await assert.rejects(resolveReminderTarget(fixture(role).client, config), /existing role/);
    const empty = fixture();
    empty.members.clear();
    await assert.rejects(resolveReminderTarget(empty.client, config), /No human/);
});

test('Friday requires a server text channel and permission to mention only the configured leader role', async () => {
    const f = fixture();
    const resolve = () => resolvePreparationTarget(f.client, channelConfig);
    await assert.rejects(resolvePreparationTarget(f.client, config), /REMINDER_CHANNEL_ID/);
    await assert.rejects(
        resolvePreparationTarget(f.client, { ...config, channelId: 'invalid' }),
        /REMINDER_CHANNEL_ID/,
    );
    await assert.rejects(resolvePreparationTarget(fixture(config.guildId).client, channelConfig), /existing role/);
    f.channel.guildId = 'other';
    await assert.rejects(resolve(), /text channel/);
    f.channel.guildId = config.guildId;
    f.channel.type = ChannelType.GuildVoice;
    await assert.rejects(resolve(), /text channel/);
    f.channel.type = ChannelType.GuildText;
    for (const permission of [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]) {
        f.permissions.remove(permission);
        await assert.rejects(resolve(), /View Channel/);
        f.permissions.add(permission);
    }
    f.role!.mentionable = false;
    await assert.rejects(resolve(), /permission to mention/);
    f.permissions.add(PermissionFlagsBits.MentionEveryone);
    assert.equal((await resolve()).channel.id, channelConfig.channelId);
    assert.deepEqual(f.posts, []);
});
