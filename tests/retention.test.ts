import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { loadRetentionCycles } from '../src/config.js';
import { DeliveryStore } from '../src/reminders/delivery-store.js';
import { ReactionStore } from '../src/reminders/reaction-store.js';
import { maintainHistory, createRetention } from '../src/reminders/retention.js';
import { retentionBoundary } from '../src/reminders/schedule.js';
import { config } from './reminder-fixture.js';

const guild = config.guildId;
const user = '345678901234567890';
const other = '456789012345678901';
const closing = new Date('2026-10-27T05:00:00Z');
const old = Date.parse('2026-10-18T19:00:00Z');
const recent = Date.parse('2026-10-25T20:00:00Z');
const future = Date.parse('2026-11-01T20:00:00Z');

async function setup(context: TestContext) {
    const directory = await mkdtemp(join(tmpdir(), 'selene-retention-'));
    context.after(() => rm(directory, { recursive: true, force: true }));
    const root = join(directory, 'data');
    const claims = join(root, 'reminder-deliveries');
    const reactions = join(root, 'reminder-reactions');
    return {
        directory,
        root,
        claims,
        reactions,
        store: new ReactionStore(reactions),
        deliveries: new DeliveryStore(claims),
    };
}

test('retention validates configuration and counts completed Amsterdam cycles across DST', () => {
    assert.equal(loadRetentionCycles({}), 8);
    assert.equal(loadRetentionCycles({ REMINDER_RETENTION_CYCLES: '52' }), 52);
    for (const value of ['0', '53', '1.5', '-1', '', 'abc']) {
        assert.throws(() => loadRetentionCycles({ REMINDER_RETENTION_CYCLES: value }), /REMINDER_RETENTION/);
    }
    assert.throws(() => retentionBoundary(closing, 0), RangeError);
    assert.equal(retentionBoundary(new Date(closing.getTime() - 1), 1).getTime(), old);
    assert.equal(retentionBoundary(closing, 1).getTime(), recent);
    assert.equal(retentionBoundary(closing, 2).getTime(), old);
    assert.equal(retentionBoundary(new Date('2026-03-31T04:00:00Z'), 2).toISOString(), '2026-03-22T20:00:00.000Z');
});

test('preview and pruning agree, preserving unresolved DMs, settings, active claims and other guilds', async context => {
    const { root, store, deliveries, claims, reactions } = await setup(context);
    const oldKey = `${guild}-dm-${old}-voting-open-${user}`;
    const retained = [
        `${guild}-channel-${recent}-preparation`,
        `${guild}-dm-${recent}-final-${user}`,
        `${guild}-dm-${future}-voting-open-${user}`,
        `${guild}-2026-10-26-final`,
        `${other}-dm-${old}-final-${user}`,
        `${guild}-2026-02-31-final`,
        `${guild}-dm-${old + 1}-final-${user}`,
        'unknown',
    ];
    for (const key of [
        oldKey,
        `${guild}-channel-${old}-preparation`,
        `${guild}-2026-10-19-final`,
        `${guild}-2026-10-18-voting-open`,
        `${guild}-2026-10-16-preparation`,
        ...retained,
    ])
        await deliveries.claim(key);
    await store.setRemindersEnabled(guild, user, false);
    await store.saveChoice(guild, user, old, 'voted');
    await store.clearChoice(`preview-${guild}-12345`, user, old);
    await store.saveChoice(other, user, old, 'voted');
    await store.saveChoice(guild, user, recent, 'snoozed');
    await store.saveChoice(guild, user, future, 'snoozed');
    await store.bind('unresolved', {
        guildId: guild,
        userId: user,
        channelId: 'dm',
        opens: old,
        closes: old + 1,
        test: false,
    });
    await mkdir(join(reactions, 'choices'));
    await writeFile(join(reactions, 'choices', `${guild}-${user}-${old}-snoozed.json`), '{}');
    for (const opens of [old, recent]) {
        await deliveries.history.save(guild, {
            at: opens,
            opens,
            kind: 'final',
            source: 'manual',
            sent: 1,
            skipped: 0,
            suppressed: 0,
            optedOut: 0,
            failed: 0,
            controlsFailed: 0,
        });
    }
    const before = await maintainHistory(guild, new Date(closing.getTime() - 1), 1, 'prune', root);
    assert.deepEqual(before.counts, { claims: 0, history: 0, selections: 0, choices: 0 });
    const preview = await maintainHistory(guild, closing, 1, 'preview', root);
    assert.deepEqual(preview.counts, { claims: 5, history: 1, selections: 2, choices: 1 });
    assert.equal(await deliveries.claim(oldKey), false);
    assert.equal(await store.choice(guild, user, old), 'voted');
    assert.deepEqual(await maintainHistory(guild, closing, 1, 'prune', root), preview);
    assert.equal(await store.choice(guild, user, old), undefined);
    assert.equal(await store.choice(guild, user, recent), 'snoozed');
    assert.equal(await store.choice(guild, user, future), 'snoozed');
    assert.equal(await store.choice(other, user, old), 'voted');
    assert.equal(await store.remindersEnabled(guild, user), false);
    assert.deepEqual(await store.messageIds(), ['unresolved']);
    assert.equal((await deliveries.history.recent(guild)).reports.length, 1);
    assert.deepEqual((await readdir(claims)).sort(), ['history', ...retained.map(key => key + '.json')].sort());
    for (const key of retained) assert.equal(await deliveries.claim(key), false);
    assert.deepEqual((await maintainHistory(guild, closing, 1, 'prune', root)).counts, before.counts);
});

test('maintenance skips symlinks, retries failed scans hourly, and runs immediately on closing', async context => {
    const { root, directory, reactions, deliveries } = await setup(context);
    const log = context.mock.method(console, 'log', () => {});
    const errors = context.mock.method(console, 'error', () => {});
    const outside = join(directory, 'outside');
    await mkdir(outside);
    await mkdir(root);
    await symlink(outside, reactions, 'dir');
    const name = `${guild}-${user}-${old}.json`;
    await mkdir(join(outside, 'selections'));
    await writeFile(join(outside, 'selections', name), 'null');
    const maintain = createRetention(guild, 1, root);
    const start = closing.getTime() - 3_600_001;
    await maintain(new Date(start));
    assert.ok(errors.mock.callCount() > 0);
    assert.deepEqual(await readdir(join(outside, 'selections')), [name]);
    await rm(reactions);
    await maintain(new Date(start + 30_000));
    assert.equal(log.mock.callCount(), 1);
    await maintain(new Date(start + 3_600_000));
    assert.equal(log.mock.callCount(), 2);
    const key = `${guild}-2026-10-18-voting-open`;
    await deliveries.claim(key);
    await maintain(closing);
    await maintain(new Date(closing.getTime() + 3_600_000));
    assert.equal(log.mock.callCount(), 3);
    assert.equal(await deliveries.claim(key), true);
});

test('CLI preview reports the eligible records without changing the volume or logging in', async context => {
    const { directory, deliveries } = await setup(context);
    const key = `${guild}-2020-01-05-voting-open`;
    await deliveries.claim(key);
    const result = spawnSync(
        process.execPath,
        ['--import', import.meta.resolve('tsx'), resolve('src/preview-retention.ts')],
        {
            cwd: directory,
            encoding: 'utf8',
            env: {
                ...process.env,
                DISCORD_TOKEN: '',
                GUILD_ID: guild,
                ADMIN_ROLE_ID: user,
                DOTENV_CONFIG_PATH: '/dev/null',
                REMINDER_RETENTION_CYCLES: '8',
            },
        },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /claims: 1/);
    assert.equal(await deliveries.claim(key), false);
});

test('retention refuses a symlinked data root and never follows individual record links', async context => {
    const { directory, root, claims, deliveries } = await setup(context);
    const key = `${guild}-2026-10-18-voting-open`;
    await deliveries.claim(key);
    const alias = join(directory, 'alias');
    await symlink(root, alias, 'dir');
    context.mock.method(console, 'error', () => {});
    const result = await maintainHistory(guild, closing, 1, 'prune', alias);
    assert.ok(result.failures > 0);
    assert.equal(await deliveries.claim(key), false);
    const link = `${guild}-2026-10-19-final.json`;
    await symlink(join(claims, key + '.json'), join(claims, link));
    await maintainHistory(guild, closing, 1, 'prune', root);
    assert.deepEqual(await readdir(claims), [link]);
});
