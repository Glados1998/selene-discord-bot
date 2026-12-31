import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadScheduleConfig } from '../src/config.js';
import { dueReminders } from '../src/reminders/schedule.js';
import { DeliveryStore } from '../src/reminders/delivery-store.js';
import { createScheduler } from '../src/reminders/scheduler.js';
import { ReactionStore } from '../src/reminders/reaction-store.js';
import { config, fixture } from './reminder-fixture.js';
import { buildReminderMessage, prepareReminder } from '../src/reminders/send.js';

const schedule = { fridayTime: '20:00', mondayTime: '20:00' };
const env = {
    REMINDERS_ENABLED: 'true',
    GUILD_ID: '123456789012345678',
    GUILD_LEADER_ROLE_ID: '234567890123456789',
    REMINDER_CHANNEL_ID: '345678901234567890',
    FRIDAY_REMINDER_TIME: '20:00',
    MONDAY_REMINDER_TIME: '20:00',
};

test('schedule validates enabled settings and can be disabled without reminder configuration', () => {
    assert.equal(loadScheduleConfig({}), undefined);
    assert.equal(loadScheduleConfig({ REMINDERS_ENABLED: 'false' }), undefined);
    assert.equal(loadScheduleConfig({ ...env, FRIDAY_REMINDER_TIME: undefined })?.fridayTime, '20:00');
    for (const key of ['FRIDAY_REMINDER_TIME', 'MONDAY_REMINDER_TIME']) {
        for (const value of ['', '17:59', '23:00', '20:60', '8pm']) {
            assert.throws(() => loadScheduleConfig({ ...env, [key]: value }), new RegExp(key));
        }
    }
    assert.throws(() => loadScheduleConfig({ REMINDERS_ENABLED: 'yes' }), /REMINDERS_ENABLED/);
});

test('all slots follow Amsterdam winter and summer time, including weeks after DST transitions', () => {
    for (const [date, kind] of [
        ['2026-10-09T18:00:00Z', 'preparation'],
        ['2026-10-30T19:00:00Z', 'preparation'],
        ['2026-10-11T19:00:00Z', 'voting-open'],
        ['2026-10-12T18:00:00Z', 'final'],
        ['2026-11-01T20:00:00Z', 'voting-open'],
        ['2026-11-02T19:00:00Z', 'final'],
        ['2026-03-29T19:00:00Z', 'voting-open'],
        ['2026-10-25T20:00:00Z', 'voting-open'],
    ] as const) {
        assert.equal(dueReminders(new Date(date), schedule)[0]?.kind, kind, date);
    }
    assert.deepEqual(dueReminders(new Date('2026-10-11T18:59:59Z'), schedule), []);
    assert.equal(dueReminders(new Date('2026-10-11T19:59:59Z'), schedule).length, 1);
    assert.deepEqual(dueReminders(new Date('2026-10-11T20:00:00Z'), schedule), []);
    assert.deepEqual(dueReminders(new Date('2026-10-13T04:00:00Z'), schedule), []);
});

test('durable claims prevent duplicate delivery across concurrent claims and restarts', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'selene-deliveries-'));
    try {
        const store = new DeliveryStore(directory);
        const claims = await Promise.all([
            store.claim('guild-2026-10-09-preparation'),
            store.claim('guild-2026-10-09-preparation'),
        ]);
        assert.equal(claims.filter(Boolean).length, 1);
        assert.equal(await new DeliveryStore(directory).claim('guild-2026-10-09-preparation'), false);
        assert.equal(await store.claim('guild-2026-10-16-preparation'), true);
        await assert.rejects(store.claim('../invalid'), /Invalid/);
        const blocked = join(directory, 'file');
        await writeFile(blocked, 'not a directory');
        await assert.rejects(new DeliveryStore(blocked).claim('test'));
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

test('scheduler skips offline clients, serializes ticks, and does not retry uncertain deliveries', async context => {
    context.mock.method(console, 'log', () => {});
    const claimed = new Set<string>();
    const failures: unknown[] = [];
    let ready = false;
    let sends = 0;
    let now = new Date('2026-10-11T19:00:00Z');
    const scheduler = createScheduler({
        schedule,
        guildId: env.GUILD_ID,
        isReady: () => ready,
        now: () => now,
        claim: async key => {
            if (claimed.has(key)) return false;
            claimed.add(key);
            return true;
        },
        prepare: async () => async () => {
            sends++;
            throw new Error('Uncertain delivery');
        },
        onError: error => {
            failures.push(error);
        },
    });
    await scheduler.tick();
    assert.equal(claimed.size, 0);
    ready = true;
    await Promise.all([scheduler.tick(), scheduler.tick()]);
    await scheduler.tick();
    assert.equal(sends, 1);
    assert.equal(failures.length, 1);
    now = new Date('2026-10-18T19:00:00Z');
    await scheduler.tick();
    assert.equal(sends, 2);
    await scheduler.stop();
    now = new Date('2026-10-25T20:00:00Z');
    await scheduler.tick();
    assert.equal(sends, 2);
});

test('scheduler never sends when durable storage fails', async () => {
    let sends = 0;
    let errors = 0;
    const scheduler = createScheduler({
        schedule,
        guildId: env.GUILD_ID,
        isReady: () => true,
        now: () => new Date('2026-10-11T19:00:00Z'),
        claim: async () => {
            throw new Error('Disk unavailable');
        },
        prepare: async () => async () => {
            sends++;
        },
        onError: () => {
            errors++;
        },
    });
    await scheduler.tick();
    assert.equal(sends, 0);
    assert.equal(errors, 1);
    await scheduler.stop();
});

test('voting DMs describe each phase and disable all mentions', () => {
    for (const kind of ['voting-open', 'final'] as const) {
        const message = buildReminderMessage(env.GUILD_LEADER_ROLE_ID, kind);
        assert.deepEqual(message.allowedMentions.roles, []);
        assert.deepEqual(message.allowedMentions.parse, []);
        assert.match(message.content, /<t:\d+:F> \(<t:\d+:R>\)/);
    }
    assert.match(buildReminderMessage(env.GUILD_LEADER_ROLE_ID, 'voting-open').content, /now open/);
    assert.match(buildReminderMessage(env.GUILD_LEADER_ROLE_ID, 'final').content, /Voting closes: <t:/);
});

test('final reminder defaults to Monday evening and never runs on Tuesday', () => {
    assert.equal(
        loadScheduleConfig({ ...env, MONDAY_REMINDER_TIME: undefined, TUESDAY_REMINDER_TIME: '19:00' })?.mondayTime,
        '20:00',
    );
    assert.deepEqual(dueReminders(new Date('2026-10-20T17:00:00Z'), schedule), []);
});

test('Friday uses the configured local time and catches up for one hour', () => {
    const custom = loadScheduleConfig({ ...env, FRIDAY_REMINDER_TIME: '21:15' })!;
    const due = (time: string) => dueReminders(new Date('2026-10-23T' + time + 'Z'), custom);
    assert.deepEqual(due('19:14:59'), []);
    assert.deepEqual(due('19:15:00'), [{ kind: 'preparation', key: '2026-10-23-preparation' }]);
    assert.deepEqual(due('20:14:59'), due('19:15:00'));
    assert.deepEqual(due('20:15:00'), []);
});

test('roster outages back off without claiming the slot, then recover exactly once across restarts', async context => {
    const directory = await mkdtemp(join(tmpdir(), 'selene-recovery-'));
    context.after(() => rm(directory, { recursive: true, force: true }));
    const store = new DeliveryStore(join(directory, 'claims'));
    const preferences = new ReactionStore(directory);
    const { client, payloads, members } = fixture();
    members.delete('blocked');
    const fetch = client.guilds.fetch.bind(client.guilds);
    let lookups = 0;
    context.mock.method(client.guilds, 'fetch', async () => {
        if (++lookups <= 2) throw new Error('Temporary roster failure');
        return fetch(config.guildId);
    });
    let time = Date.parse('2026-10-18T19:00:00Z');
    let claims = 0;
    const errors: unknown[] = [];
    const start = () =>
        createScheduler({
            guildId: config.guildId,
            schedule,
            isReady: () => true,
            now: () => new Date(time),
            prepare: (kind, now) => prepareReminder(client, config, kind, now, store, preferences),
            claim: key => {
                claims++;
                return store.claim(key);
            },
            onError: error => errors.push(error),
        });
    const scheduler = start();
    await scheduler.tick();
    time += 30_000;
    await scheduler.tick();
    time += 30_000;
    await scheduler.tick();
    assert.equal(lookups, 2);
    assert.equal(errors.length, 2);
    assert.equal(claims, 0);
    assert.equal(payloads.length, 0);
    time += 30_000;
    await Promise.all([scheduler.tick(), scheduler.tick()]);
    await scheduler.tick();
    assert.equal(lookups, 3);
    assert.equal(claims, 1);
    assert.equal(payloads.length, 1);
    await scheduler.stop();
    const restarted = start();
    await restarted.tick();
    await restarted.stop();
    assert.equal(claims, 2);
    assert.equal(payloads.length, 1);
});

test('a late roster cannot send or claim a stale slot and the next slot remains eligible', async () => {
    let now = new Date('2026-10-18T19:59:30Z');
    const claimed: string[] = [];
    const sent: string[] = [];
    const scheduler = createScheduler({
        schedule,
        guildId: config.guildId,
        isReady: () => true,
        now: () => now,
        prepare: async kind => {
            if (kind === 'voting-open') now = new Date('2026-10-18T20:00:00Z');
            return async () => sent.push(kind);
        },
        claim: async key => {
            claimed.push(key);
            return true;
        },
    });
    await scheduler.tick();
    await scheduler.tick();
    assert.deepEqual(claimed, []);
    assert.deepEqual(sent, []);
    now = new Date('2026-10-19T18:00:00Z');
    await scheduler.tick();
    assert.deepEqual(claimed, [`${config.guildId}-2026-10-19-final`]);
    assert.deepEqual(sent, ['final']);
});

test('a partially written schedule claim is never released or sent twice', async () => {
    let time = Date.parse('2026-10-18T19:00:00Z');
    let attempts = 0;
    let sends = 0;
    const scheduler = createScheduler({
        schedule,
        guildId: config.guildId,
        isReady: () => true,
        now: () => new Date(time),
        claim: async () => {
            if (++attempts === 1) throw new Error('Sync failed after exclusive creation');
            return false;
        },
        prepare: async () => async () => {
            sends++;
        },
        onError: () => {},
    });
    for (let i = 0; i < 4; i++) {
        await scheduler.tick();
        time += 30_000;
    }
    assert.equal(attempts, 2);
    assert.equal(sends, 0);
});
