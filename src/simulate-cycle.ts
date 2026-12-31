/** One local, accelerated exercise. This entry point never dispatches guild commands. */
import { DiagnosticError, logError } from './errors.js';
import 'dotenv/config';
import { once } from 'node:events';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { Client, Events, GatewayIntentBits, Partials, Routes, type ClientEvents } from 'discord.js';
import {
    loadDeploymentConfig,
    loadCommandAccessConfig,
    loadReminderConfig,
    loadScheduleConfig,
    reminderTimes,
} from './config.js';
import { createScheduler } from './reminders/scheduler.js';
import { preparationReminder, finalReminder, votingWindow, displayTime } from './reminders/schedule.js';
import { buildPreparationMessage, buildReminderMessage, deliverLeaderDMs } from './reminders/send.js';
import { handleReminderReaction, trackReminder } from './reminders/reactions.js';
import { ReactionStore } from './reminders/reaction-store.js';
import { DeliveryStore } from './reminders/delivery-store.js';
import { cleanupPreviousCycles } from './reminders/cleanup.js';

const testApp = '1562946759708114984';
const testGuild = '959100101677158411';
const label = '**TEST CYCLE · No in-game vote required**\n';

async function run() {
    const { clientId, guildId, token } = loadDeploymentConfig();
    const { adminRoleId } = loadCommandAccessConfig();
    const { roleId } = loadReminderConfig();
    if (
        clientId !== testApp ||
        guildId !== testGuild ||
        loadScheduleConfig() ||
        process.env.NODE_ENV === 'production'
    ) {
        throw new DiagnosticError('Use the dedicated test application and guild with automatic reminders disabled.');
    }
    const schedule = reminderTimes();
    const client = new Client({
        intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.DirectMessageReactions],
        partials: [Partials.Channel, Partials.Message, Partials.Reaction, Partials.User],
    });
    const abort = new AbortController();
    const stop = () => abort.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    client.on(Events.Error, error => logError('Test client connection failed', error));
    try {
        await Promise.all([
            once(client, Events.ClientReady, { signal: AbortSignal.timeout(30_000) }),
            client.login(token),
        ]);
        if (!client.isReady() || client.user.id !== testApp) throw new DiagnosticError('Unexpected bot identity.');
        const application = await client.application.fetch();
        const owner = application.owner;
        if (!owner || !('username' in owner)) throw new DiagnosticError('Expected an individually owned test bot.');
        const guild = await client.guilds.fetch(guildId);
        const tester = await guild.members.fetch({ user: owner.id, force: true });
        if (
            tester.user.bot ||
            !tester.roles.cache.has(adminRoleId) ||
            !tester.roles.cache.has(roleId) ||
            roleId === guildId
        ) {
            throw new DiagnosticError('Test bot owner must hold the admin and leader roles.');
        }

        await mkdir('data/simulations', { recursive: true });
        const directory = await mkdtemp('data/simulations/cycle-');
        const messages = new ReactionStore(directory);
        const deliveries = new DeliveryStore(directory + '/claims');
        const window = votingWindow();
        const final = finalReminder(window.opens, schedule.mondayTime);
        let simulatedNow = preparationReminder(window.opens, schedule.fridayTime);
        const start = Date.now();
        const openAt = new Date(start + 5_000);
        const checkAt = new Date(start + 95_000);
        const closeAt = new Date(start + 140_000);
        const pending = new Set<Promise<void>>();
        let errors = 0;
        let reactions = 0;
        let closing = false;
        function listen(action: 'add' | 'remove') {
            return (...[reaction, user]: ClientEvents['messageReactionAdd']) => {
                if (closing || user.id !== tester.id || !['✅', '💤'].includes(reaction.emoji.name ?? '')) return;
                const task = handleReminderReaction(reaction, user, guildId, messages, simulatedNow, action, label)
                    .then(async () => {
                        const binding = await messages.message(reaction.message.id);
                        if (!binding || binding.reactable === false) return;
                        reactions++;
                        console.log(
                            'Reaction',
                            action,
                            reaction.emoji.name,
                            'saved choice',
                            (await messages.choice(guildId, tester.id, window.opens.getTime())) ?? 'none',
                        );
                    })
                    .catch(error => {
                        errors++;
                        logError('Reaction processing failed', error);
                    });
                pending.add(task);
                void task.finally(() => pending.delete(task));
            };
        }
        client.on(Events.MessageReactionAdd, listen('add'));
        client.on(Events.MessageReactionRemove, listen('remove'));
        const render: typeof buildReminderMessage = (name, kind, now) => {
            const payload = buildReminderMessage(name, kind, now);
            const instructions =
                kind === 'voting-open'
                    ? 'Try ✅ or 💤 below. Leave one selected to skip the final DM, or clear both to receive it.\nFinal check ' +
                      displayTime(checkAt) +
                      '\n'
                    : '';
            payload.content =
                label +
                instructions +
                '\n' +
                payload.content.replace(
                    'Voting closes: ' + displayTime(window.closes),
                    'Test cleanup ' + displayTime(closeAt),
                );
            return payload;
        };
        let preparationSent = false;
        let openingSent = false;
        let finalChecked = false;
        const scheduler = createScheduler({
            guildId,
            schedule,
            isReady: () => client.isReady(),
            now: () => simulatedNow,
            claim: key => deliveries.claim(key),
            prepare: async kind => async () => {
                if (kind === 'preparation') {
                    const preview = buildPreparationMessage(simulatedNow);
                    preview.content = label + preview.content.replace(displayTime(window.opens), displayTime(openAt));
                    const message = await tester.send(preview);
                    await trackReminder(
                        message,
                        kind,
                        {
                            guildId,
                            userId: tester.id,
                            channelId: message.channelId,
                            opens: window.opens.getTime(),
                            closes: window.closes.getTime(),
                            test: true,
                        },
                        messages,
                    );
                    preparationSent = true;
                    return;
                }
                const result = await deliverLeaderDMs(
                    [tester],
                    guildId,
                    kind,
                    simulatedNow,
                    deliveries,
                    messages,
                    render,
                );
                if (result.failed.length || result.controlsFailed.length)
                    throw new DiagnosticError('Test DM or reaction setup failed.');
                if (kind === 'voting-open') openingSent = result.sent === 1;
                else finalChecked = result.sent + result.suppressed === 1;
            },
            onError: error => {
                throw error;
            },
        });
        const waitUntil = async (target: Date) => {
            await delay(Math.max(0, target.getTime() - Date.now()), undefined, { signal: abort.signal });
        };
        console.log('Test owner verified. Isolated run', directory);
        try {
            abort.signal.throwIfAborted();
            await scheduler.tick();
            if (!preparationSent) throw new DiagnosticError('Preparation was not delivered.');
            console.log('Private Friday preview sent. Opening in 5 seconds.');
            await waitUntil(openAt);
            simulatedNow = window.opens;
            await scheduler.tick();
            if (!openingSent) throw new DiagnosticError('Opening was not delivered.');
            console.log('Opening DM sent. Final check in 90 seconds, cleanup in 135 seconds.');
            await waitUntil(checkAt);
            simulatedNow = final;
            await scheduler.tick();
            if (!finalChecked) throw new DiagnosticError('Final reminder check did not run.');
            console.log('Final check complete. Closing in 45 seconds.');
            await waitUntil(closeAt);
        } catch (error) {
            // Report the original failure even if verification of cleanup also fails.
            logError('Simulation failed', error);
            process.exitCode = 1;
        }
        closing = true;
        await scheduler.stop();
        await Promise.allSettled(pending);
        const ids = await messages.messageIds();
        const dm = await tester.createDM();
        const result = await cleanupPreviousCycles(client, guildId, window.closes, messages);
        console.log('Simulated Tuesday cleanup', result);
        // Confirm absence using uncached REST reads, never scan the conversation.
        let gone = 0;
        for (const id of ids) {
            try {
                await client.rest.get(Routes.channelMessage(dm.id, id));
            } catch (error) {
                if ((error as { code?: number }).code !== 10008) throw error;
                gone++;
            }
        }
        console.log(
            'Discord confirmed removed',
            gone,
            'of',
            ids.length,
            'reaction events',
            reactions,
            'errors',
            errors,
        );
        if (gone !== ids.length || result.failed.length || errors)
            throw new DiagnosticError('Incomplete exercise. Inspect the isolated run records.');
    } finally {
        await client.destroy();
    }
}

run().catch(error => {
    logError('Cycle simulation stopped', error);
    process.exitCode = 1;
});
