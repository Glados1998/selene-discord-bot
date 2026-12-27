/** Discord command visibility is not authorization: enforce server and exact role at runtime. */
import { MessageFlags, type ChatInputCommandInteraction } from 'discord.js';
import type { loadCommandAccessConfig } from '../config.js';

export type CommandAccessConfig = ReturnType<typeof loadCommandAccessConfig>;

export async function authorizeCommand(
    interaction: ChatInputCommandInteraction,
    config: CommandAccessConfig,
    access: 'admin' | 'leader' | 'public' = 'admin',
): Promise<boolean> {
    if (!interaction.inGuild() || interaction.guildId !== config.guildId) {
        await interaction.reply({
            content: 'Commands are only available in the configured server.',
            flags: MessageFlags.Ephemeral,
        });
        return false;
    }

    if (access === 'public') return true;

    const roles = interaction.member?.roles;
    const roleId = access === 'leader' ? config.leaderRoleId : config.adminRoleId;
    const authorized =
        roleId &&
        roleId !== config.guildId &&
        (Array.isArray(roles) ? roles.includes(roleId) : roles?.cache.has(roleId) === true);
    if (!authorized) {
        const content =
            access === 'leader'
                ? 'Only guild leaders can manage their Landsraad reminder DMs.'
                : 'Only members with the configured admin role can use this command.';
        await interaction.reply({ content, flags: MessageFlags.Ephemeral });
        return false;
    }
    return true;
}
