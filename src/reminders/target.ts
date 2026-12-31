/** Resolve the leader role within the configured server for both delivery methods. */
import { DiagnosticError } from '../errors.js';
import { ChannelType, PermissionFlagsBits, type Client } from 'discord.js';
import type { loadReminderConfig } from '../config.js';

export type ReminderConfig = ReturnType<typeof loadReminderConfig>;

async function resolveLeaderRole(client: Client, config: ReminderConfig) {
    const guild = await client.guilds.fetch(config.guildId);
    const role = await guild.roles.fetch(config.roleId);
    if (!role || role.id === guild.id) {
        throw new DiagnosticError('GUILD_LEADER_ROLE_ID must identify an existing role other than @everyone.');
    }
    return { guild, role };
}

/** Fetch the complete guild roster for DMs only. */
export async function resolveReminderTarget(client: Client, config: ReminderConfig) {
    const { guild, role } = await resolveLeaderRole(client, config);
    const members = await guild.members.fetch();
    const leaders = members.filter(member => !member.user.bot && member.roles.cache.has(role.id));
    if (!leaders.size) throw new DiagnosticError('No human members have the configured guild leader role.');
    return { guild, role, leaders };
}

export async function resolvePreparationTarget(client: Client, config: ReminderConfig) {
    if (!config.channelId || !/^[1-9]\d{16,19}$/.test(config.channelId)) {
        throw new DiagnosticError('Set REMINDER_CHANNEL_ID to the Friday discussion channel ID.');
    }
    const { guild, role } = await resolveLeaderRole(client, config);
    const channel = await guild.channels.fetch(config.channelId);
    if (!channel || channel.type !== ChannelType.GuildText || channel.guildId !== guild.id) {
        throw new DiagnosticError('REMINDER_CHANNEL_ID must be a text channel in the configured server.');
    }
    const permissions = channel.permissionsFor(await guild.members.fetchMe());
    if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
        throw new DiagnosticError('The bot needs View Channel and Send Messages in the Friday discussion channel.');
    }
    if (!role.mentionable && !permissions.has(PermissionFlagsBits.MentionEveryone)) {
        throw new DiagnosticError(
            'The bot needs permission to mention the guild leader role in the Friday discussion channel.',
        );
    }
    return { channel, role };
}
