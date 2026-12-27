import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { DeliveryStore } from '../src/reminders/delivery-store.js';
import { DeliveryHistory, formatReport } from '../src/reminders/history.js';
import { ReactionStore } from '../src/reminders/reaction-store.js';
import { prepareReminder, sendReminder } from '../src/reminders/send.js';
import { config, fixture } from './reminder-fixture.js';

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
