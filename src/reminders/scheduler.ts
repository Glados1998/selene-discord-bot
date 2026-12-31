/** Serial polling with durable claims. Failed or uncertain sends are deliberately not retried. */
import { logError } from '../errors.js';
import { dueReminders, type ScheduleConfig, type ScheduledReminderKind } from './schedule.js';

interface SchedulerOptions {
    schedule: ScheduleConfig | undefined;
    cleanup?: (now: Date) => Promise<unknown>;
    guildId: string;
    claim: (key: string) => Promise<boolean>;
    // Resolving a roster must have no delivery side effects. Only the returned function may send.
    prepare: (kind: ScheduledReminderKind, now: Date) => Promise<() => Promise<unknown>>;
    isReady: () => boolean;
    now?: () => Date;
    onError?: (error: unknown) => void;
}

export function createScheduler(options: SchedulerOptions) {
    let running: Promise<void> | undefined;
    let stopped = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    let lastClaimed: string | undefined;
    let retry: { key: string; after: number; delay: number } | undefined;
    const clock = options.now ?? (() => new Date());
    function report(context: string, error: unknown): void {
        if (options.onError) options.onError(error);
        else logError(context, error);
    }

    async function run(): Promise<void> {
        if (!options.isReady()) return;
        try {
            await options.cleanup?.(clock());
        } catch (error) {
            report('Scheduled cleanup failed', error);
        }
        if (!options.schedule) return;
        const now = clock();
        for (const occurrence of dueReminders(now, options.schedule)) {
            if (stopped) break;
            const key = `${options.guildId}-${occurrence.key}`;
            if (lastClaimed === key || (retry?.key === key && now.getTime() < retry.after)) continue;
            let deliver;
            try {
                deliver = await options.prepare(occurrence.kind, now);
                // A slow roster fetch can outlive the catch-up window or a shutdown request.
                if (
                    stopped ||
                    !options.isReady() ||
                    !dueReminders(clock(), options.schedule).some(slot => slot.key === occurrence.key)
                )
                    continue;
                const claimed = await options.claim(key);
                lastClaimed = key;
                retry = undefined;
                if (!claimed) continue;
            } catch (error) {
                // Only preparation and acquiring the claim can retry. Never release a claim.
                const delay = retry?.key === key ? Math.min(retry.delay * 2, 300_000) : 30_000;
                retry = { key, delay, after: clock().getTime() + delay };
                report(
                    `Could not prepare or claim ${occurrence.key}. Retrying in ${delay / 1000}s if still due`,
                    error,
                );
                continue;
            }
            try {
                await deliver();
                console.log(`Scheduled reminder processed: ${occurrence.key}`);
            } catch (error) {
                report(`Delivery failed for ${occurrence.key}. Check delivery logs before any manual send`, error);
            }
        }
    }

    // Share the in-flight promise so slow REST requests cannot overlap the next poll.
    function tick(): Promise<void> {
        if (stopped) return Promise.resolve();
        if (running) return running;
        running = run().finally(() => {
            running = undefined;
        });
        return running;
    }

    function poll(): void {
        void tick().catch(error => report('Scheduler poll failed', error));
    }

    return {
        tick,
        start() {
            if (timer || stopped) return;
            timer = setInterval(poll, 30_000);
            poll();
        },
        async stop() {
            stopped = true;
            if (timer) clearInterval(timer);
            await running;
        },
    };
}
