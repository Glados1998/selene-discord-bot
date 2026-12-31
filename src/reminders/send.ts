/** Shared manual/scheduled delivery. Text is conditional because game outcomes are not queried. */
import { DiagnosticError, logError } from '../errors.js';
import { escapeMarkdown, type Client, type GuildMember } from 'discord.js';
import { resolvePreparationTarget, resolveReminderTarget, type ReminderConfig } from './target.js';
import { displayTime, isPreparationDay, votingWindow, type ScheduledReminderKind } from './schedule.js';

import { reactionStore, type ReactionStore } from './reaction-store.js';
import { trackReminder, reactionInstructions } from './reactions.js';
import { deliveryStore, type DeliveryStore } from './delivery-store.js';
import type { DeliveryReport } from './history.js';

type DeliveryState = Pick<DeliveryStore, 'claim'> & Partial<Pick<DeliveryStore, 'history'>>;

type VotingReminderKind = Exclude<ScheduledReminderKind, 'preparation'>;

/** Only real channel delivery supplies a role. Previews and simulations cannot ping anyone. */
export function buildPreparationMessage(now: Date, roleId?: string) {
    const window = votingWindow(now);
    const opening = now >= window.opens ? votingWindow(window.closes).opens : window.opens;
    return {
        content: [
            roleId ? `<@&${roleId}>` : '@Guild Leaders',
            '**🏛️ Landsraad — Votes on the next decrees will open soon**',
            'Which decrees would make the biggest difference for your members this cycle?',
            'We’d love to hear what comes up in discussions within your guild. Feel free to share your priorities here so we can decide together which decrees to support as House Atreides.',
            `If Atreides wins against the Harkonnen, voting is scheduled to open ${displayTime(opening)}.`,
        ].join('\n\n'),
        allowedMentions: { parse: [] as [], roles: roleId ? [roleId] : [], users: [], repliedUser: false },
    };
}

const messages = {
    'voting-open':
        '**Landsraad voting is now open**\n\nCheck this cycle’s result in Dune: Awakening. If Atreides can vote, please cast your votes for the decrees agreed in our guild discussion.',
    final: '**Landsraad voting closes soon**\n\nIf Atreides can vote this cycle and you haven’t voted yet, please cast your votes for the decrees agreed in our guild discussion before the deadline below. Already voted? You’re all set.',
};

export function buildReminderMessage(
    displayName: string,
    kind: VotingReminderKind = 'voting-open',
    now: Date = new Date(),
) {
    const window = votingWindow(now);
    const body = `${messages[kind]}\n\nVoting closes: ${displayTime(window.closes)}\n\n${reactionInstructions}`;
    return {
        content: `Hello ${escapeMarkdown(displayName)},\n\n${body}\n\nManage future DMs with \`/reminders\` in the server.`,
        // Names cannot trigger mentions.
        allowedMentions: { parse: [] as [], roles: [], users: [], repliedUser: false },
    };
}

export async function sendReminder(
    client: Client,
    config: ReminderConfig,
    kind: ScheduledReminderKind = 'voting-open',
    now: Date = new Date(),
    store: DeliveryState = deliveryStore,
    preferences: ReactionStore = reactionStore,
) {
    const deliver = await prepareReminder(client, config, kind, now, store, preferences, 'manual');
    return deliver();
}

/** Read-only preparation. The scheduler can safely repeat this step before claiming a slot. */
export async function prepareReminder(
    client: Client,
    config: ReminderConfig,
    kind: ScheduledReminderKind,
    now: Date,
    store: DeliveryState,
    preferences: ReactionStore = reactionStore,
    source: DeliveryReport['source'] = 'scheduled',
) {
    const window = votingWindow(now);
    let deliver: () => Promise<ReturnType<typeof emptyResult>>;
    if (kind === 'preparation') {
        if (!isPreparationDay(now))
            throw new DiagnosticError('Preparation reminders can only be sent on Friday in Europe/Amsterdam.');
        const { channel, role } = await resolvePreparationTarget(client, config);
        deliver = async () => {
            const result = emptyResult();
            // The same server-wide claim protects manual and scheduled sends, even if the channel changes.
            const key = `${config.guildId}-channel-${window.opens.getTime()}-preparation`;
            if (!(await store.claim(key))) {
                result.skipped++;
                return result;
            }
            try {
                await channel.send(buildPreparationMessage(now, role.id));
                result.sent++;
            } catch (error) {
                logError('Could not confirm Friday role ping', error);
                result.failed.push(channel.id);
            }
            return result;
        };
    } else {
        if (now < window.opens || now >= window.closes) {
            throw new DiagnosticError(
                'Voting is outside the scheduled window. Use /reminder-send test:true for a private preview.',
            );
        }
        const { leaders } = await resolveReminderTarget(client, config);
        deliver = () => deliverLeaderDMs(leaders.values(), config.guildId, kind, now, store, preferences);
    }
    return async () => {
        const result = await deliver();
        // Diagnostics never control delivery. Even a failed report write must not trigger a retry.
        try {
            await store.history?.save(config.guildId, {
                at: now.getTime(),
                opens: window.opens.getTime(),
                kind,
                source,
                sent: result.sent,
                skipped: result.skipped,
                suppressed: result.suppressed,
                optedOut: result.optedOut,
                failed: result.failed.length,
                controlsFailed: result.controlsFailed.length,
            });
        } catch (error) {
            logError('Could not save reminder delivery report', error);
        }
        return result;
    };
}

function emptyResult() {
    return {
        sent: 0,
        skipped: 0,
        suppressed: 0,
        optedOut: 0,
        failed: [] as string[],
        controlsFailed: [] as string[],
    };
}

/** Shared after roster resolution so an isolated exercise can target just its verified tester. */
export async function deliverLeaderDMs(
    leaders: Iterable<GuildMember>,
    guildId: string,
    kind: VotingReminderKind,
    now: Date,
    store: DeliveryState,
    preferences: ReactionStore,
    render = buildReminderMessage,
) {
    const window = votingWindow(now);
    const result = emptyResult();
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
                await trackReminder(
                    message,
                    kind,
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
                logError(`Could not track reminder or set up reactions for ${member.id}`, error);
                result.controlsFailed.push(member.id);
            }
        });
    }
    console.log('Landsraad DM delivery:', result);
    return result;
}
