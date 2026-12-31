/** Private setup diagnostics; invoked only after the central admin-role check. */
import { scheduleSummary } from '../reminders/schedule.js';
import { describeError, logError } from '../errors.js';
import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { loadReminderConfig, loadScheduleConfig } from '../config.js';
import { reactionStore } from '../reminders/reaction-store.js';
import { resolvePreparationTarget, resolveReminderTarget } from '../reminders/target.js';

export const reminderCheck = {
    data: new SlashCommandBuilder()
        .setName('reminder-check')
        .setDescription('Check the Friday role ping, discussion channel and voting DM recipients')
        .setDefaultMemberPermissions(0),
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        try {
            const config = loadReminderConfig();
            if (interaction.guildId !== config.guildId) {
                await interaction.editReply('Run this command in the configured Selene - Atreides server.');
                return;
            }
            const { role, leaders } = await resolveReminderTarget(interaction.client, config);
            let enabled = 0;
            for (const leader of leaders.values()) {
                if (await reactionStore.remindersEnabled(config.guildId, leader.id)) enabled++;
            }
            let fridayStatus: string;
            try {
                const { channel } = await resolvePreparationTarget(interaction.client, config);
                fridayStatus = `Friday role ping ready in <#${channel.id}>. DM preferences apply only to voting DMs.`;
            } catch (error) {
                fridayStatus = `Friday role ping unavailable. ${describeError(error)}`;
            }
            const schedule = loadScheduleConfig();
            const scheduleStatus = schedule
                ? `Weekly schedule (Europe/Amsterdam): ${scheduleSummary(schedule)}. Voting closes Tuesday 06:00. The bot must remain running.`
                : 'Automatic reminders are disabled.';
            await interaction.editReply({
                content: `Voting DM roster is ready.\nRole: <@&${role.id}>\nGuild leaders: ${leaders.size} human, ${enabled} with DMs on, ${leaders.size - enabled} opted out.\n${fridayStatus}\n${scheduleStatus}\nDM privacy settings can only be checked by sending. No reminder was sent by this check.`,
                allowedMentions: { parse: [] },
            });
        } catch (error) {
            logError('Reminder configuration check failed', error);
            await interaction.editReply({
                content: `Reminder target is not ready: ${describeError(error)}`,
                allowedMentions: { parse: [] },
            });
        }
    },
};
