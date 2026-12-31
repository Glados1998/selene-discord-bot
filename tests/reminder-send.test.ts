import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ReactionStore } from '../src/reminders/reaction-store.js';
import { test, type TestContext } from 'node:test';
import { MessageFlags, type ChatInputCommandInteraction } from 'discord.js';
import { buildPreparationMessage, sendReminder as deliverReminder } from '../src/reminders/send.js';
import { displayTime } from '../src/reminders/schedule.js';
import { reminderSend } from '../src/commands/reminder-send.js';
import { channelConfig, config, fixture, type ReminderPayload } from './reminder-fixture.js';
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
test('Friday shows the upcoming Sunday across the clock change, even for mid-vote previews', () => {
    for (const date of ['2026-10-16T18:00:00Z', '2026-10-18T19:00:00Z', '2026-10-23T18:00:00Z']) {
        const { content } = buildPreparationMessage(new Date(date));
        const opens = date.startsWith('2026-10-16') ? now : new Date('2026-10-25T20:00:00Z');
        assert.ok(content.includes(displayTime(opens)));
        assert.equal(content.split('\n\n')[1], '**🏛️ Landsraad — Votes on the next decrees will open soon**');
        assert.match(content, /within your guild.*share your priorities here/);
        assert.doesNotMatch(content, /quick poll|guild chat|take the shortlist back/i);
        assert.doesNotMatch(content, /✅|💤|Voting closes|now open/);
    }
});

test('manual preparation is limited to Friday in Amsterdam', async context => {
    const sendReminder = await setup(context);
    const f = fixture();
    f.members.delete('blocked');
    for (const time of ['2026-10-15T21:59:59Z', '2026-10-16T22:00:00Z', now.toISOString()]) {
        await assert.rejects(sendReminder(f.client, channelConfig, 'preparation', new Date(time), store()), /Friday/);
    }
    assert.equal(f.payloads.length, 0);
    assert.equal(
        (await sendReminder(f.client, channelConfig, 'preparation', new Date('2026-10-15T22:00:00Z'), store())).sent,
        1,
    );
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
        const reactions: string[] = [];
        for (const kind of ['final', 'preparation']) {
            await reminderSend.execute({
                guildId: config.guildId,
                options: { getBoolean: () => true, getString: () => kind },
                user: {
                    id: 'admin',
                    displayName: 'Admin',
                    send: async (payload: ReminderPayload) => {
                        payloads.push(payload);
                        return {
                            id: kind,
                            channelId: 'dm-admin',
                            react: async (emoji: string) => {
                                reactions.push(emoji);
                            },
                        };
                    },
                },
                deferReply: async (payload: unknown) => assert.deepEqual(payload, { flags: MessageFlags.Ephemeral }),
                editReply: async (payload: string) => {
                    replies.push(payload);
                },
            } as unknown as ChatInputCommandInteraction);
        }
        assert.deepEqual(reactions, ['✅', '💤']);
        assert.equal(payloads.length, 2);
        assert.match(payloads[1]!.content, /TEST PREVIEW[\s\S]*decrees/);
        assert.match(replies[1]!, /only to you/);
        assert.doesNotMatch(payloads[1]!.content, /<@|Hello|\/reminders/);
        assert.deepEqual(payloads[1]!.allowedMentions.roles, []);
        assert.doesNotMatch(replies[1]!, /✅|💤/);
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

test('admin Friday sends post only once and report channel results privately', async context => {
    const directory = await mkdtemp(join(tmpdir(), 'selene-friday-'));
    const cwd = process.cwd();
    const env = process.env;
    context.after(async () => {
        process.env = env;
        process.chdir(cwd);
        await rm(directory, { recursive: true, force: true });
    });
    process.chdir(directory);
    process.env = {
        ...env,
        GUILD_ID: config.guildId,
        GUILD_LEADER_ROLE_ID: config.roleId,
        REMINDER_CHANNEL_ID: channelConfig.channelId,
    };
    context.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-16T18:00:00Z') });
    const { client, posts, payloads, channel } = fixture();
    const replies: string[] = [];
    const interaction = {
        client,
        guildId: config.guildId,
        options: { getBoolean: () => false, getString: () => 'preparation' },
        deferReply: async (payload: unknown) => assert.deepEqual(payload, { flags: MessageFlags.Ephemeral }),
        editReply: async (content: string) => {
            replies.push(content);
        },
    } as unknown as ChatInputCommandInteraction;
    await reminderSend.execute(interaction);
    await reminderSend.execute(interaction);
    assert.match(replies[0]!, /posted with the guild leader role ping/);
    assert.match(replies[1]!, /already attempted/);
    assert.equal(posts.length, 1);
    context.mock.timers.setTime(Date.parse('2026-10-18T19:00:00Z'));
    await reminderSend.execute(interaction);
    assert.match(replies[2]!, /only be posted on Friday/);
    context.mock.timers.setTime(Date.parse('2026-10-23T18:00:00Z'));
    context.mock.method(channel, 'send', async () => {
        throw new Error('uncertain');
    });
    await reminderSend.execute(interaction);
    assert.match(replies[3]!, /Could not confirm the Friday role ping/);
    assert.deepEqual(payloads, []);
});
