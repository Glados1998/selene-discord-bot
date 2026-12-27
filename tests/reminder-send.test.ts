import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ReactionStore } from '../src/reminders/reaction-store.js';
import { test, type TestContext } from 'node:test';
import { MessageFlags, type ChatInputCommandInteraction } from 'discord.js';
import { sendReminder as deliverReminder } from '../src/reminders/send.js';
import { reminderSend } from '../src/commands/reminder-send.js';
import { config, fixture, type ReminderPayload } from './reminder-fixture.js';
async function setup(context: TestContext) {
    const directory = await mkdtemp(join(tmpdir(), 'selene-reactions-'));
    context.after(() => rm(directory, { recursive: true, force: true }));
    const preferences = new ReactionStore(directory);
    return (...args: Parameters<typeof deliverReminder>) =>
        deliverReminder(args[0], args[1], args[2], args[3], args[4], preferences);
}
const now = new Date('2026-10-18T19:00:00Z');
function store() {
    const keys = new Set<string>();
    return {
        claim: async (key: string) => {
            if (keys.has(key)) return false;
            keys.add(key);
            return true;
        },
    };
}
test('personal DMs isolate failures and deduplicate manual/scheduled sends across a cycle', async context => {
    const sendReminder = await setup(context);
    const f = fixture();
    const claims = store();
    assert.deepEqual(await sendReminder(f.client, config, 'voting-open', now, claims), {
        sent: 1,
        skipped: 0,
        suppressed: 0,
        optedOut: 0,
        failed: ['blocked'],
        controlsFailed: [],
    });
    assert.deepEqual(await sendReminder(f.client, config, 'voting-open', now, claims), {
        sent: 0,
        skipped: 2,
        suppressed: 0,
        optedOut: 0,
        failed: [],
        controlsFailed: [],
    });
    assert.equal(f.payloads.length, 2);
    assert.match(f.payloads[0]!.payload.content, /Hello Duke \\?\*/);
    assert.deepEqual(f.payloads[0]!.payload.allowedMentions, { parse: [], roles: [], users: [], repliedUser: false });
    await sendReminder(f.client, config, 'final', new Date('2026-10-19T18:00:00Z'), claims);
    await sendReminder(f.client, config, 'voting-open', new Date('2026-10-25T20:00:00Z'), claims);
    assert.equal(f.payloads.length, 6);
});
test('manual sends reject outside the window, including exact closing, before roster or claims', async context => {
    const sendReminder = await setup(context);
    const f = fixture();
    for (const date of ['2026-10-18T18:59:59Z', '2026-10-20T04:00:00Z']) {
        await assert.rejects(sendReminder(f.client, config, 'voting-open', new Date(date), store()), /outside/);
    }
    assert.equal(f.payloads.length, 0);
});
test('storage failure prevents sending and concurrent calls claim each recipient once', async context => {
    const sendReminder = await setup(context);
    const f = fixture();
    const result = await sendReminder(f.client, config, 'voting-open', now, {
        claim: async () => {
            throw new Error('disk');
        },
    });
    assert.deepEqual(result.failed, ['leader', 'blocked']);
    assert.equal(f.payloads.length, 0);
    const claims = store();
    await Promise.all([
        sendReminder(f.client, config, 'voting-open', now, claims),
        sendReminder(f.client, config, 'voting-open', now, claims),
    ]);
    assert.equal(f.payloads.length, 2);
});
test('test option sends only to invoking admin without resolving recipients', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'selene-preview-'));
    const cwd = process.cwd();
    process.chdir(directory);
    const original = { ...process.env };
    Object.assign(process.env, { GUILD_ID: config.guildId, GUILD_LEADER_ROLE_ID: config.roleId });
    const payloads: ReminderPayload[] = [];
    const replies: string[] = [];
    try {
        await reminderSend.execute({
            guildId: config.guildId,
            options: { getBoolean: () => true, getString: () => 'final' },
            user: {
                id: 'admin',
                displayName: 'Admin',
                send: async (payload: ReminderPayload) => {
                    payloads.push(payload);
                    return { id: 'preview', channelId: 'dm-admin', react: async () => {} };
                },
            },
            deferReply: async (payload: unknown) => assert.deepEqual(payload, { flags: MessageFlags.Ephemeral }),
            editReply: async (payload: string) => {
                replies.push(payload);
            },
        } as unknown as ChatInputCommandInteraction);
        assert.equal(payloads.length, 1);
        assert.match(payloads[0]!.content, /TEST PREVIEW/);
        assert.match(payloads[0]!.content, /voting closes soon/);
        assert.match(replies[0]!, /only to you/);
    } finally {
        process.chdir(cwd);
        await rm(directory, { recursive: true, force: true });
        for (const key of ['GUILD_ID', 'GUILD_LEADER_ROLE_ID']) {
            if (original[key] === undefined) delete process.env[key];
            else process.env[key] = original[key];
        }
    }
});

test('a corrupt selection or failed claim skips only that leader and preserves other claims', async context => {
    const directory = await mkdtemp(join(tmpdir(), 'selene-isolation-'));
    context.after(() => rm(directory, { recursive: true, force: true }));
    const settings = new ReactionStore(directory);
    const claims = store();
    const roster = fixture();
    const leader = roster.members.get('leader')!;
    roster.members.delete('blocked');
    roster.members.set('second', { ...leader, id: 'second' });
    roster.members.set('third', { ...leader, id: 'third' });
    await settings.saveChoice(config.guildId, 'leader', now.getTime(), 'snoozed');
    const path = join(directory, 'selections', `${config.guildId}-leader-${now.getTime()}.json`);
    await writeFile(path, '{invalid');
    const broken = {
        claim: async (key: string) => {
            if (key.endsWith('-second')) throw new Error('disk');
            return claims.claim(key);
        },
    };
    const result = await deliverReminder(roster.client, config, 'final', now, broken, settings);
    assert.deepEqual(result.failed, ['leader', 'second']);
    assert.equal(result.sent, 1);
    assert.equal(roster.payloads.length, 1);
    await settings.clearChoice(config.guildId, 'leader', now.getTime());
    const next = await deliverReminder(roster.client, config, 'final', now, claims, settings);
    assert.equal(next.sent, 2);
    assert.equal(next.skipped, 1);
});
