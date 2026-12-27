/** Shared manual/scheduled delivery. Text is conditional because game outcomes are not queried. */
import { DiagnosticError, logError } from '../errors.js';
import { escapeMarkdown, type Client, type GuildMember } from 'discord.js';
import { resolveReminderTarget, type ReminderConfig } from './target.js';
import { displayTime, votingWindow, type ScheduledReminderKind } from './schedule.js';

import { reactionStore, type ReactionStore } from './reaction-store.js';
import { addReminderReactions, reactionInstructions } from './reactions.js';
import { DeliveryStore } from './delivery-store.js';
const deliveryStore = new DeliveryStore('data/reminder-deliveries');

const messages = {
    'voting-open':
        '**Landsraad voting is now open**\n\nCheck this cycle’s result in Dune: Awakening. If Atreides can vote, please cast your votes for the decrees agreed in our guild discussion.',
    final: '**Landsraad voting closes soon**\n\nIf Atreides can vote this cycle and you haven’t voted yet, please cast your votes for the decrees agreed in our guild discussion before the deadline below. Already voted? You’re all set.',
};

export function buildReminderMessage(
    displayName: string,
    kind: ScheduledReminderKind = 'voting-open',
    now: Date = new Date(),
) {
    const window = votingWindow(now);
    return {
        content: `Hello ${escapeMarkdown(displayName)},\n\n${messages[kind]}\n\nVoting closes: ${displayTime(window.closes)}\n\n${reactionInstructions}\n\nManage future DMs with \`/reminders\` in the server.`,
        // Names cannot trigger mentions.
        allowedMentions: { parse: [] as [], roles: [], users: [], repliedUser: false },
    };
}

export async function sendReminder(
    client: Client,
    config: ReminderConfig,
    kind: ScheduledReminderKind = 'voting-open',
    now: Date = new Date(),
    store: Pick<DeliveryStore, 'claim'> = deliveryStore,
    preferences: ReactionStore = reactionStore,
) {
    const deliver = await prepareReminder(client, config, kind, now, store, preferences);
    return deliver();
}

/** Read-only preparation. The scheduler can safely repeat this step before claiming a slot. */
export async function prepareReminder(
    client: Client,
    config: ReminderConfig,
    kind: ScheduledReminderKind,
    now: Date,
    store: Pick<DeliveryStore, 'claim'>,
    preferences: ReactionStore = reactionStore,
) {
    const window = votingWindow(now);
    if (now < window.opens || now >= window.closes) {
        throw new DiagnosticError(
            'Voting is outside the scheduled window. Use /reminder-send test:true for a private preview.',
        );
    }
    const { leaders } = await resolveReminderTarget(client, config);
    return () => deliverLeaderDMs(leaders.values(), config.guildId, kind, now, store, preferences);
}

/** Shared after roster resolution so an isolated exercise can target just its verified tester. */
export async function deliverLeaderDMs(
    leaders: Iterable<GuildMember>,
    guildId: string,
    kind: ScheduledReminderKind,
    now: Date,
    store: Pick<DeliveryStore, 'claim'>,
    preferences: ReactionStore,
    render = buildReminderMessage,
) {
    const window = votingWindow(now);
    const result = {
        sent: 0,
        skipped: 0,
        suppressed: 0,
        optedOut: 0,
        failed: [] as string[],
        controlsFailed: [] as string[],
    };
    for (const member of leaders) {
        await preferences.withRecipient(guildId, member.id, async () => {
            try {
                if (!(await preferences.remindersEnabled(guildId, member.id))) {
                    result.optedOut++;
                    return;
                }
                if (await preferences.choice(guildId, member.id, window.opens.getTime())) {
                    result.suppressed++;
                    return;
                }
                const key = `${guildId}-dm-${window.opens.getTime()}-${kind}-${member.id}`;
                if (!(await store.claim(key))) {
                    result.skipped++;
                    return;
                }
            } catch (error) {
                // Fail closed for this leader only. A partial claim must never be removed.
                logError(`Could not verify reminder state for ${member.id}`, error);
                result.failed.push(member.id);
                return;
            }
            let message;
            try {
                message = await member.send(render(member.displayName, kind, now));
                result.sent++;
            } catch (error) {
                // A rejected or uncertain send remains claimed to avoid duplicate DMs.
                logError(`Could not confirm reminder DM for ${member.id}`, error);
                result.failed.push(member.id);
                return;
            }
            try {
                await addReminderReactions(
                    message,
                    {
                        guildId,
                        userId: member.id,
                        channelId: message.channelId,
                        opens: window.opens.getTime(),
                        closes: window.closes.getTime(),
                        test: false,
                    },
                    preferences,
                );
            } catch (error) {
                // The DM was delivered: report setup failure separately, never resend it.
                logError(`Could not set up reminder reactions for ${member.id}`, error);
                result.controlsFailed.push(member.id);
            }
        });
    }
    console.log('Landsraad DM delivery:', result);
    return result;
}
