/** Manual delivery after central authorization; the guild lock only prevents concurrent sends. */
import { logError } from '../errors.js';
import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { loadReminderConfig } from '../config.js';
import { trackReminder } from '../reminders/reactions.js';
import { reminderKinds, votingWindow } from '../reminders/schedule.js';
import { buildPreparationMessage, buildReminderMessage, sendReminder } from '../reminders/send.js';

// Prevent concurrent manual requests from producing overlapping deliveries.
const activeGuilds = new Set<string>();

export const reminderSend = {
    data: new SlashCommandBuilder()
        .setName('reminder-send')
        .setDescription('Send or preview a Landsraad reminder for guild leaders')
        .addStringOption(option =>
            option
                .setName('kind')
                .setDescription('Which reminder to send or preview (default: voting open)')
                .addChoices(
                    { name: 'Friday preparation (server role ping)', value: 'preparation' },
                    { name: 'Voting open', value: 'voting-open' },
                    { name: 'Closing soon', value: 'final' },
                ),
        )
        .addBooleanOption(option =>
            option.setName('test').setDescription('Send a labelled preview only to yourself, at any time'),
        )
        .setDefaultMemberPermissions(0),
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const guildId = interaction.guildId!;
        if (activeGuilds.has(guildId)) {
            await interaction.editReply('A reminder is already being sent.');
            return;
        }
        activeGuilds.add(guildId);
        try {
            const config = loadReminderConfig();
            if (guildId !== config.guildId) {
                await interaction.editReply('Run this command in the configured Selene - Atreides server.');
                return;
            }
            const requested = interaction.options.getString('kind') ?? 'voting-open';
            const kind = reminderKinds.find(value => value === requested);
            if (!kind) {
                await interaction.editReply('Unknown reminder type. Check the registered command options.');
                return;
            }
            const preparation = kind === 'preparation';
            if (interaction.options.getBoolean('test') === true) {
                const now = new Date();
                const payload = preparation
                    ? buildPreparationMessage(now)
                    : buildReminderMessage(interaction.user.displayName, kind, now);
                const heading = preparation
                    ? 'TEST PREVIEW — Friday preparation'
                    : 'TEST PREVIEW — this does not confirm voting is open.';
                payload.content = `**${heading}**\n${payload.content}`;
                try {
                    const message = await interaction.user.send(payload);
                    const window = votingWindow(now);
                    try {
                        await trackReminder(message, kind, {
                            guildId,
                            userId: interaction.user.id,
                            channelId: message.channelId,
                            opens: window.opens.getTime(),
                            closes: window.closes.getTime(),
                            test: true,
                        });
                    } catch {
                        await interaction.editReply(
                            preparation
                                ? 'Test DM sent, but automatic cleanup could not be set up. Check the bot storage.'
                                : 'Test DM sent, but its reactions could not be set up. Check the bot storage and connection before retrying.',
                        );
                        return;
                    }
                    await interaction.editReply(
                        preparation
                            ? 'Friday preview sent only to you. No server message was posted and no role was pinged.'
                            : 'Test DM sent only to you. Try ✅ or 💤 in the DM. Test reactions do not change your real reminder settings. No cycle delivery was recorded.',
                    );
                } catch {
                    await interaction.editReply(
                        'Could not confirm your test DM. Check your DMs and server privacy settings.',
                    );
                }
                return;
            }
            let message;
            try {
                message = await sendReminder(interaction.client, config, kind);
            } catch (error) {
                logError('Reminder delivery failed', error);
                await interaction.editReply(
                    `Could not confirm reminder delivery. ${preparation ? 'The role ping can only be posted on Friday (Europe/Amsterdam).' : 'Voting must be within its scheduled window.'} Use /reminder-check to check the channel and leader role, or /reminder-send kind:${kind} test:true for a preview.`,
                );
                return;
            }
            // Keep confirmation failures separate from delivery.
            if (preparation) {
                if (message.sent)
                    await interaction.editReply('Friday discussion posted with the guild leader role ping.');
                else if (message.skipped)
                    await interaction.editReply(
                        'The Friday role ping was already attempted this cycle. No duplicate was posted.',
                    );
                else
                    await interaction.editReply(
                        'Could not confirm the Friday role ping. Check the channel and server logs. The bot will not retry this post.',
                    );
                return;
            }
            await interaction.editReply({
                content: `Leader DMs: ${message.sent} sent, ${message.skipped} already attempted this cycle, ${message.optedOut} opted out, ${message.suppressed} skipped because they voted or snoozed, ${message.failed.length} failed or uncertain. ${message.controlsFailed.length} delivered DMs had reaction setup problems. Failed attempts are not retried automatically.${message.failed.length || message.controlsFailed.length ? ' Check the server logs for recipient IDs.' : ''}`,
                allowedMentions: { parse: [] },
            });
        } catch (error) {
            logError('Manual reminder command failed', error);
            await interaction.editReply(
                'The command could not finish. Check server logs and DM delivery results before retrying and run /reminder-check to verify configuration.',
            );
        } finally {
            activeGuilds.delete(guildId);
        }
    },
};
