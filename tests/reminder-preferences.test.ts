import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { MessageFlags, type ChatInputCommandInteraction } from 'discord.js';
import { reminders } from '../src/commands/reminders.js';
import { DeliveryStore } from '../src/reminders/delivery-store.js';
import { ReactionStore } from '../src/reminders/reaction-store.js';
import { sendReminder } from '../src/reminders/send.js';
import { config, fixture } from './reminder-fixture.js';

const sunday = new Date('2026-10-18T19:00:00Z');
const monday = new Date('2026-10-19T18:00:00Z');
const nextSunday = new Date('2026-10-25T20:00:00Z');

async function setup(context: TestContext) {
    const directory = await mkdtemp(join(tmpdir(), 'selene-settings-'));
    context.after(() => rm(directory, { recursive: true, force: true }));
    const store = new ReactionStore(directory);
    const claims = new DeliveryStore(join(directory, 'claims'));
    const f = fixture();
    f.members.delete('blocked');
    return { ...f, store, claims, directory };
}

async function command(store: ReactionStore, action: string) {
    let reply = '';
    await reminders.execute(
        {
            guildId: config.guildId,
            user: { id: 'leader' },
            options: { getSubcommand: () => action },
            deferReply: async (data: unknown) => assert.deepEqual(data, { flags: MessageFlags.Ephemeral }),
            editReply: async (data: { content: string; allowedMentions: unknown }) => {
                assert.deepEqual(data.allowedMentions, { parse: [] });
                reply = data.content;
            },
        } as unknown as ChatInputCommandInteraction,
        store,
    );
    return reply;
}

test('leaders can privately disable voting DMs across restarts and cycles, then resume without a lost claim', async context => {
    const { client, payloads, store, claims, directory } = await setup(context);
    assert.match(await command(store, 'status'), /DMs are on/);
    for (const action of ['off', 'off', 'status'])
        assert.match(await command(store, action), /DMs are off.*Friday’s role ping/);
    const restarted = new ReactionStore(directory);
    assert.equal(await restarted.remindersEnabled(config.guildId, 'other'), true);
    assert.equal(await restarted.remindersEnabled('another-guild', 'leader'), true);
    for (const [kind, time] of [
        ['voting-open', sunday],
        ['final', monday],
        ['voting-open', nextSunday],
    ] as const) {
        const result = await sendReminder(client, config, kind, time, claims, restarted);
        assert.equal(result.optedOut, 1);
    }
    assert.equal(payloads.length, 0);
    for (const action of ['on', 'on', 'status']) assert.match(await command(restarted, action), /DMs are on/);
    assert.equal((await sendReminder(client, config, 'voting-open', nextSunday, claims, store)).sent, 1);
    await command(store, 'off');
    await command(store, 'on');
    assert.equal((await sendReminder(client, config, 'voting-open', nextSunday, claims, store)).skipped, 1);
    assert.equal(payloads.length, 1);
});

for (const choice of ['voted', 'snoozed'] as const) {
    test(`turning DMs back on respects the current cycle’s ${choice} reaction`, async context => {
        const { store, client, claims } = await setup(context);
        await store.saveChoice(config.guildId, 'leader', sunday.getTime(), choice);
        await command(store, 'off');
        await command(store, 'on');
        assert.equal((await sendReminder(client, config, 'final', monday, claims, store)).suppressed, 1);
        assert.equal((await sendReminder(client, config, 'voting-open', nextSunday, claims, store)).sent, 1);
    });
}

test('an unreadable setting skips only that recipient and a failed change never reports success', async context => {
    const { store, claims } = await setup(context);
    context.mock.method(store, 'setRemindersEnabled', async () => {
        throw new Error('private storage path');
    });
    const reply = await command(store, 'off');
    assert.match(reply, /couldn’t confirm/);
    assert.doesNotMatch(reply, /DMs are off|private storage path/);
    context.mock.method(store, 'remindersEnabled', async (_guild: string, user: string) => {
        if (user === 'blocked') throw new Error('unreadable');
        return true;
    });
    const roster = fixture();
    const result = await sendReminder(roster.client, config, 'voting-open', sunday, claims, store);
    assert.deepEqual(result.failed, ['blocked']);
    assert.equal(result.sent, 1);
    assert.deepEqual(
        roster.payloads.map(entry => entry.id),
        ['leader'],
    );
});
