import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { DeliveryStore } from '../src/reminders/delivery-store.js';
import { DeliveryHistory, formatReport } from '../src/reminders/history.js';
import { ReactionStore } from '../src/reminders/reaction-store.js';
import { prepareReminder, sendReminder } from '../src/reminders/send.js';
import { channelConfig, config, fixture } from './reminder-fixture.js';

const sunday = new Date('2026-10-18T19:00:00Z');
const monday = new Date('2026-10-19T18:00:00Z');
async function setup(context: TestContext) {
    const directory = await mkdtemp(join(tmpdir(), 'selene-history-'));
    context.after(() => rm(directory, { recursive: true, force: true }));
    return {
        ...fixture(),
        store: new DeliveryStore(directory),
        history: join(directory, 'history'),
        preferences: new ReactionStore(join(directory, 'settings')),
    };
}

test('restart preserves separate aggregate reports for manual and scheduled runs without recipient details', async context => {
    const { client, store, history, preferences } = await setup(context);
    const deliver = await prepareReminder(client, config, 'voting-open', sunday, store, preferences);
    assert.deepEqual(await store.history.recent(config.guildId), { reports: [], unreadable: 0 });
    await deliver();
    await sendReminder(client, config, 'voting-open', new Date(sunday.getTime() + 1), store, preferences);
    await preferences.setRemindersEnabled(config.guildId, 'blocked', false);
    await preferences.saveChoice(config.guildId, 'leader', sunday.getTime(), 'voted');
    await sendReminder(client, config, 'final', monday, store, preferences);
    const restarted = new DeliveryHistory(history);
    const { reports, unreadable } = await restarted.recent(config.guildId);
    assert.equal(unreadable, 0);
    assert.equal(reports.length, 3);
    assert.match(formatReport(reports[0]!), /Final \(manual\).*1 opted out · 1 voted or snoozed/s);
    assert.equal(reports[1]!.skipped, 2);
    assert.match(formatReport(reports[2]!), /Opening \(scheduled\).*1 sent · 1 failed or uncertain/s);
    assert.deepEqual((await restarted.recent('999')).reports, []);
    for (const name of await readdir(history)) {
        assert.doesNotMatch(await readFile(join(history, name), 'utf8'), /leader|blocked|Duke|message-|Landsraad/);
    }
    await restarted.save(config.guildId, { ...reports[0]!, at: monday.getTime() + 1 });
    const last = await restarted.recent(config.guildId);
    assert.equal(last.reports.length, 3);
    assert.equal(last.reports[0]!.at, monday.getTime() + 1);
});

test('bad history is isolated, and recording failures cannot cause a second DM', async context => {
    const { client, store, history, preferences, payloads } = await setup(context);
    const errors = context.mock.method(console, 'error', () => {});
    await sendReminder(client, config, 'voting-open', sunday, store, preferences);
    const [name] = await readdir(history);
    await writeFile(join(history, name!), '{bad');
    assert.equal((await store.history.recent(config.guildId)).unreadable, 1);
    await writeFile(join(history, name!), JSON.stringify({ kind: '@everyone' }));
    assert.equal((await store.history.recent(config.guildId)).unreadable, 1);
    context.mock.method(store.history, 'save', async () => {
        throw new Error('private data');
    });
    const first = await sendReminder(client, config, 'final', monday, store, preferences);
    const second = await sendReminder(client, config, 'final', monday, store, preferences);
    assert.equal(first.sent, 1);
    assert.equal(second.skipped, 2);
    assert.equal(payloads.length, 4);
    assert.match(
        JSON.stringify(errors.mock.calls.map(call => call.arguments)),
        /Could not save reminder delivery report/,
    );
    assert.doesNotMatch(JSON.stringify(errors.mock.calls.map(call => call.arguments)), /private data/);
});

test('one Friday role ping per cycle leaves voting DMs and cleanup independent', async context => {
    const { client, members, store, preferences, reactions, posts, payloads } = await setup(context);
    members.delete('blocked');
    await preferences.setRemindersEnabled(config.guildId, 'leader', false);
    const friday = new Date('2026-10-16T18:00:00Z');
    const scheduled = await prepareReminder(client, channelConfig, 'preparation', friday, store, preferences);
    assert.equal(posts.length, 0);
    assert.equal((await sendReminder(client, channelConfig, 'preparation', friday, store, preferences)).sent, 1);
    assert.equal((await scheduled()).skipped, 1);
    assert.equal(posts.length, 1);
    assert.ok(posts[0]!.content.startsWith(`<@&${config.roleId}>`));
    assert.deepEqual(posts[0]!.allowedMentions, { parse: [], roles: [config.roleId], users: [], repliedUser: false });
    assert.deepEqual(payloads, []);
    assert.deepEqual(reactions, []);
    assert.deepEqual(await preferences.messageIds(), []);
    const { reports, unreadable } = await store.history.recent(config.guildId);
    assert.equal(unreadable, 0);
    assert.equal(reports.length, 2);
    for (const report of reports) {
        assert.equal(report.opens, sunday.getTime());
        assert.match(formatReport(report), /Friday role ping/);
        assert.doesNotMatch(formatReport(report), /opted out|reaction/);
    }
    await preferences.setRemindersEnabled(config.guildId, 'leader', true);
    assert.equal((await sendReminder(client, config, 'voting-open', sunday, store, preferences)).sent, 1);
    assert.equal((await sendReminder(client, config, 'final', monday, store, preferences)).sent, 1);
    assert.deepEqual(reactions, ['✅', '💤', '✅', '💤']);
    assert.equal(posts.length, 1);
    const nextFriday = new Date('2026-10-23T18:00:00Z');
    const next = await prepareReminder(client, channelConfig, 'preparation', nextFriday, store, preferences);
    assert.equal((await next()).sent, 1);
    assert.equal(posts.length, 2);
});

test('missing permissions leave Friday recoverable, uncertain channel sends stay claimed', async context => {
    const { client, role, channel, store, preferences, payloads } = await setup(context);
    const friday = new Date('2026-10-16T18:00:00Z');
    const attempt = () => sendReminder(client, channelConfig, 'preparation', friday, store, preferences);
    role!.mentionable = false;
    await assert.rejects(attempt(), /permission to mention/);
    role!.mentionable = true;
    const post = context.mock.method(channel, 'send', async () => {
        throw new Error('uncertain');
    });
    assert.deepEqual((await attempt()).failed, [channel.id]);
    assert.match(formatReport((await store.history.recent(config.guildId)).reports[0]!), /failed or uncertain/);
    assert.equal((await attempt()).skipped, 1);
    assert.equal(post.mock.callCount(), 1);
    assert.deepEqual(payloads, []);
});
