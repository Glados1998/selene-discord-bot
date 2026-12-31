/** Process entry point: validate configuration, connect, start scheduling, and drain on shutdown. */
import { scheduleSummary } from './reminders/schedule.js';
import { logError } from './errors.js';
import 'dotenv/config';
import { createBot } from './bot.js';
import { loadBotConfig, loadScheduleConfig, loadCommandAccessConfig, loadRetentionCycles } from './config.js';
import { Events } from 'discord.js';
import { createRetention } from './reminders/retention.js';
import { deliveryStore } from './reminders/delivery-store.js';
import { createScheduler } from './reminders/scheduler.js';
import { createCycleCleanup } from './reminders/cleanup.js';
import { prepareReminder } from './reminders/send.js';

async function main(): Promise<void> {
    const config = loadBotConfig();
    const schedule = loadScheduleConfig();
    const access = loadCommandAccessConfig();
    const retention = createRetention(access.guildId, loadRetentionCycles());
    const client = createBot(access);
    const cleanup = createCycleCleanup(client, access.guildId);
    const scheduler = createScheduler({
        schedule,
        guildId: access.guildId,
        cleanup: async now => {
            const results = await Promise.allSettled([cleanup(now), retention(now)]);
            for (const result of results) {
                if (result.status === 'rejected') logError('Scheduled maintenance failed', result.reason);
            }
        },
        claim: key => deliveryStore.claim(key),
        prepare: (kind, now) => prepareReminder(client, schedule!, kind, now, deliveryStore),
        isReady: () => client.isReady(),
    });
    client.once(Events.ClientReady, () => {
        if (schedule) {
            console.log(`Reminders enabled (Europe/Amsterdam): ${scheduleSummary(schedule)}.`);
        } else {
            console.log('Automatic reminders are disabled; cycle DM cleanup remains active.');
        }
        scheduler.start();
    });

    async function shutdown(): Promise<void> {
        await scheduler.stop();
        await client.destroy();
    }

    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
        process.once(signal, () => {
            void shutdown().catch(error => {
                logError('Failed to shut down the bot', error);
                process.exitCode = 1;
            });
        });
    }

    try {
        await client.login(config.token);
    } catch (error) {
        await shutdown();
        throw error;
    }
}

main().catch(error => {
    logError('Bot startup failed', error);
    process.exitCode = 1;
});
