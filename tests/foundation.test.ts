import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { Events, type ChatInputCommandInteraction, type Interaction } from 'discord.js';
import { commands } from '../src/commands/index.js';
import { createBot } from '../src/bot.js';
import { loadBotConfig, loadDeploymentConfig } from '../src/config.js';

const environment = {
    DISCORD_TOKEN: 'test-token',
    CLIENT_ID: '123456789012345678',
    GUILD_ID: '234567890123456789',
    ADMIN_ROLE_ID: '345678901234567890',
};

test('configuration rejects missing values and malformed Discord IDs', () => {
    for (const name of ['DISCORD_TOKEN', 'CLIENT_ID', 'GUILD_ID']) {
        assert.throws(() => loadDeploymentConfig({ ...environment, [name]: ' ' }), new RegExp(name));
    }
    for (const name of ['CLIENT_ID', 'GUILD_ID']) {
        assert.throws(() => loadDeploymentConfig({ ...environment, [name]: 'not-an-id' }), new RegExp(name));
    }
    assert.equal(loadDeploymentConfig(environment).guildId, environment.GUILD_ID);
    assert.deepEqual(loadBotConfig({ DISCORD_TOKEN: ' test-token ' }), { token: 'test-token' });
});

test('command dispatch replies, ignores unrelated interactions, and survives a rejected reply', async context => {
    const client = createBot({ guildId: environment.GUILD_ID, adminRoleId: environment.ADMIN_ROLE_ID });
    const errors = context.mock.method(console, 'error', () => {});
    const replies: string[] = [];
    context.mock.method(commands[0]!, 'execute', async (interaction: ChatInputCommandInteraction) => {
        await interaction.reply('Test response');
    });
    const interaction = {
        isChatInputCommand: () => true,
        commandName: 'status',
        inGuild: () => true,
        guildId: environment.GUILD_ID,
        member: { roles: [environment.ADMIN_ROLE_ID] },
        reply: async (text: string) => {
            replies.push(text);
        },
    };
    try {
        client.emit(Events.InteractionCreate, interaction as unknown as Interaction);
        client.emit(Events.InteractionCreate, { ...interaction, commandName: 'unknown' } as unknown as Interaction);
        client.emit(Events.InteractionCreate, {
            ...interaction,
            isChatInputCommand: () => false,
        } as unknown as Interaction);
        await setImmediate();
        assert.deepEqual(replies, ['Test response']);
        client.emit(Events.InteractionCreate, {
            ...interaction,
            reply: async () => {
                throw new Error('Simulated reply failure');
            },
        } as unknown as Interaction);
        await setImmediate();
        assert.equal(errors.mock.callCount(), 1);
        client.emit(Events.Error, new Error('Simulated client failure'));
        assert.equal(errors.mock.callCount(), 2);
    } finally {
        await client.destroy();
    }
});

test('entry points exit unsuccessfully when configuration is missing', () => {
    for (const entry of ['index', 'deploy-commands', 'simulate-cycle']) {
        const result = spawnSync(process.execPath, ['--import', 'tsx', `src/${entry}.ts`], {
            encoding: 'utf8',
            env: { ...process.env, DOTENV_CONFIG_PATH: '/dev/null', DISCORD_TOKEN: '' },
            timeout: 5000,
        });
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, /Missing required environment variable: DISCORD_TOKEN/);
    }
});

test('registration and login failures produce a nonzero exit without network access', () => {
    for (const [entry, stub] of [
        ['deploy-commands', 'REST.prototype.put = async () => { throw new Error("Simulated failure"); };'],
        ['index', 'Client.prototype.login = async () => { throw new Error("Simulated failure"); };'],
    ]) {
        const result = spawnSync(
            process.execPath,
            [
                '--import',
                'tsx',
                '--input-type=module',
                '-e',
                `import { REST, Client } from 'discord.js'; ${stub} await import('./src/${entry}.ts');`,
            ],
            {
                encoding: 'utf8',
                env: { ...process.env, ...environment, DOTENV_CONFIG_PATH: '/dev/null' },
                timeout: 5000,
            },
        );
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, /(?:Bot startup|Command registration) failed: Unknown error/);
        assert.doesNotMatch(result.stderr, /Simulated failure/);
    }
});

test('the accelerated simulation rejects an unrelated application before login', () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/simulate-cycle.ts'], {
        encoding: 'utf8',
        env: {
            ...process.env,
            ...environment,
            DOTENV_CONFIG_PATH: '/dev/null',
            GUILD_LEADER_ROLE_ID: '456789012345678901',
            REMINDERS_ENABLED: 'false',
        },
        timeout: 5000,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /dedicated test application/);
});

test('ready starts the scheduler and shutdown stops polling without Discord or storage access', () => {
    // Exercise the real entry point in a child so its process signal listeners stay isolated.
    const stub = `
        import { Client, Events } from 'discord.js';
        Client.prototype.login = async function () {
            this.emit(Events.ClientReady, { user: { tag: 'offline' } });
            setImmediate(() => process.emit('SIGTERM'));
            return 'offline';
        };
        Client.prototype.isReady = () => false;
        Client.prototype.destroy = async () => console.log('Disconnected');
        await import('./src/index.ts');
    `;
    const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', stub], {
        encoding: 'utf8',
        env: { ...process.env, ...environment, DOTENV_CONFIG_PATH: '/dev/null', REMINDERS_ENABLED: 'false' },
        timeout: 5000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Logged in as offline/);
    assert.match(result.stdout, /Automatic reminders are disabled/);
    assert.match(result.stdout, /Disconnected/);
});
