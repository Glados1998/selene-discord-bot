import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { reactionStore, type ReactionStore } from '../reminders/reaction-store.js';
import { votingWindow } from '../reminders/schedule.js';

/** The central command gate checks the configured server and guild leader role. */
export const reminders = {
    data: new SlashCommandBuilder()
        .setName('reminders')
        .setDescription('Manage your own Landsraad reminder DMs')
        .addSubcommand(sub =>
            sub.setName('status').setDescription('Check your DM setting and this cycle’s reminder status'),
        )
        .addSubcommand(sub =>
            sub.setName('off').setDescription('Stop Landsraad reminder DMs until you turn them back on'),
        )
        .addSubcommand(sub => sub.setName('on').setDescription('Resume Landsraad reminder DMs')),
    async execute(interaction: ChatInputCommandInteraction, store: ReactionStore = reactionStore): Promise<void> {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const guildId = interaction.guildId!;
        const userId = interaction.user.id;
        const action = interaction.options.getSubcommand();
        let content: string;
        try {
            content = await store.withRecipient(guildId, userId, async () => {
                if (action === 'off') {
                    await store.setRemindersEnabled(guildId, userId, false);
                    return '**Landsraad reminder DMs are off.** You won’t receive opening or final reminders until you use `/reminders on`.';
                }
                const enabled = action === 'on' || (await store.remindersEnabled(guildId, userId));
                if (!enabled) return '**Landsraad reminder DMs are off.** Use `/reminders on` to resume them.';
                const now = new Date();
                const window = votingWindow(now);
                const choice =
                    now >= window.opens ? await store.choice(guildId, userId, window.opens.getTime()) : undefined;
                if (action === 'on') await store.setRemindersEnabled(guildId, userId, true);
                const cycle = choice
                    ? `You ${choice === 'voted' ? 'marked yourself as voted' : 'snoozed reminders'} this cycle, so reminders resume next cycle.`
                    : 'You’re eligible for upcoming opening and final reminders.';
                return `**Landsraad reminder DMs are on.** ${cycle}\nUse \`/reminders off\` to stop them.`;
            });
        } catch {
            content =
                'I couldn’t confirm your reminder setting. Please try `/reminders status` again or contact an admin.';
        }
        await interaction.editReply({ content, allowedMentions: { parse: [] } });
    },
};
