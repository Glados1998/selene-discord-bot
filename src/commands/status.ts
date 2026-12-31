import { scheduleSummary } from '../reminders/schedule.js';
import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { deliveryStore } from '../reminders/delivery-store.js';
import { formatReport } from '../reminders/history.js';
import { loadRetentionCycles, loadReminderConfig, loadScheduleConfig } from '../config.js';
import { resolvePreparationTarget, resolveReminderTarget } from '../reminders/target.js';

/** Checks connectivity and reminder prerequisites without sending a notification. */
export const status = {
    data: new SlashCommandBuilder()
        .setName('status')
        .setDescription('Check bot connectivity, uptime, schedule, and reminder readiness')
        .setDefaultMemberPermissions(0),
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        // Acknowledge before REST checks; Discord requires a prompt initial response.
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const lines = [
            `Discord connection: ${interaction.client.isReady() ? 'ready' : 'not ready'}`,
            `Process uptime: ${Math.floor(process.uptime() / 60)} minutes`,
            `Gateway latency: ${interaction.client.ws.ping >= 0 ? `${Math.round(interaction.client.ws.ping)} ms` : 'not measured yet'}`,
        ];
        try {
            const schedule = loadScheduleConfig();
            lines.push(
                schedule
                    ? `Configured schedule (Europe/Amsterdam): ${scheduleSummary(schedule)}`
                    : 'Automatic reminders: disabled',
            );
        } catch {
            lines.push('Schedule configuration: invalid');
        }
        try {
            await resolveReminderTarget(interaction.client, loadReminderConfig());
            lines.push('Reminder role and DM recipients: ready');
        } catch {
            // Do not expose raw API errors or configuration values in Discord.
            lines.push('Reminder target: check failed; run /reminder-check for details');
        }
        try {
            await resolvePreparationTarget(interaction.client, loadReminderConfig());
            lines.push('Friday role ping: ready');
        } catch {
            lines.push('Friday role ping unavailable. Run /reminder-check for details.');
        }
        try {
            // Use a unique directory, never a delivery claim, so diagnostics cannot
            // suppress or duplicate a scheduled reminder. Remove it after probing.
            for (const folder of [
                'reminder-deliveries',
                'reminder-deliveries/history',
                'reminder-reactions/preferences',
                'reminder-reactions/messages',
                'reminder-reactions/selections',
            ]) {
                await mkdir(`data/${folder}`, { recursive: true, mode: 0o700 });
                const probe = await mkdtemp(`data/${folder}/.health-`);
                await rm(probe, { recursive: true });
            }
            lines.push('Reminder storage: writable');
        } catch {
            lines.push('Reminder storage: write check failed');
        }
        try {
            const { reports, unreadable } = await deliveryStore.history.recent(interaction.guildId!);
            lines.push(`History retention: ${loadRetentionCycles()} completed cycles`, '', '**Recent reminder runs**');
            if (reports.length) lines.push(...reports.map(formatReport));
            else lines.push('No completed runs recorded.');
            if (unreadable) lines.push(`Unreadable reports: ${unreadable}`);
            lines.push('Discord acceptance does not confirm anyone read a message.');
        } catch {
            lines.push('Delivery history unavailable. Check storage and retention settings.');
        }
        await interaction.editReply({ content: lines.join('\n'), allowedMentions: { parse: [] } });
    },
};
