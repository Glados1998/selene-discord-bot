import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';

export const info = {
    data: new SlashCommandBuilder()
        .setName('info')
        .setDescription('Learn about the Landsraad Herald and its public commands'),
    async execute(interaction: ChatInputCommandInteraction): Promise<void> {
        await interaction.reply({
            flags: MessageFlags.Ephemeral,
            content: [
                '**Landsraad Herald**',
                'The Herald helps Selene - Atreides coordinate Landsraad decree voting in Dune: Awakening. It DMs guild leaders when voting opens and again before voting closes.',
                '',
                '**Commands available to everyone in this server**',
                '• `/schedule` — see when voting opens and closes, plus the weekly reminder schedule.',
                '• `/info` — learn what the Herald does and which public commands you can use.',
                '',
                '**Guild leaders**',
                'Use `/reminders status`, `/reminders off` or `/reminders on` to manage your DMs. React with ✅ to confirm you voted or 💤 to snooze just this cycle.',
                '',
                'Check the in-game outcome against the Harkonnen and vote according to our guild discussion if voting is available to us. The Herald records your reaction but cannot verify the result or cast votes in the game.',
            ].join('\n'),
            allowedMentions: { parse: [] },
        });
    },
};
