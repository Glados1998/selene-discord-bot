import { ChannelType, PermissionsBitField, PermissionFlagsBits, Collection, type Client } from 'discord.js';
import type { buildPreparationMessage, buildReminderMessage } from '../src/reminders/send.js';
export type ReminderPayload = ReturnType<typeof buildReminderMessage>;
export const config = { guildId: '123456789012345678', roleId: '234567890123456789' };
export const channelConfig = { ...config, channelId: '345678901234567890' };
export function fixture(roleId: string | null = config.roleId) {
    const payloads: { id: string; payload: ReminderPayload }[] = [];
    const reactions: string[] = [];
    const members = new Collection(
        ['leader', 'blocked', 'ordinary', 'bot'].map(id => [
            id,
            {
                id,
                displayName: id === 'leader' ? 'Duke *Leto*' : id,
                user: { bot: id === 'bot' },
                roles: { cache: new Map(id === 'ordinary' ? [] : [[config.roleId, {}]]) },
                send: async (payload: ReminderPayload) => {
                    payloads.push({ id, payload });
                    if (id === 'blocked') throw new Error('DM disabled');
                    return {
                        id: `message-${payloads.length}`,
                        channelId: `dm-${id}`,
                        react: async (emoji: string) => {
                            reactions.push(emoji);
                        },
                    };
                },
            },
        ]),
    );
    const posts: ReturnType<typeof buildPreparationMessage>[] = [];
    const permissions = new PermissionsBitField([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]);
    const channel = {
        id: channelConfig.channelId,
        guildId: config.guildId,
        type: ChannelType.GuildText,
        permissionsFor: () => permissions,
        send: async (payload: ReturnType<typeof buildPreparationMessage>) => {
            posts.push(payload);
        },
    };
    const role = roleId ? { id: roleId, mentionable: true } : null;
    const client = {
        guilds: {
            fetch: async () => ({
                id: config.guildId,
                roles: { fetch: async () => role },
                channels: { fetch: async (id: string) => (id === channel.id ? channel : null) },
                members: { fetch: async () => members, fetchMe: async () => ({}) },
            }),
        },
    } as unknown as Client;
    return { client, payloads, members, reactions, role, channel, permissions, posts };
}
