/** Pure environment parsers: validate before connecting; errors name keys, never values. */
import { DiagnosticError } from './errors.js';
type Environment = Record<string, string | undefined>;

function required(env: Environment, name: string): string {
    const value = env[name]?.trim();
    if (!value) throw new DiagnosticError(`Missing required environment variable: ${name}`);
    return value;
}

function snowflake(env: Environment, name: string): string {
    const value = required(env, name);
    if (!/^[1-9]\d{16,19}$/.test(value)) {
        throw new DiagnosticError(`${name} must be a Discord ID (17–20 digits).`);
    }
    return value;
}

export function loadBotConfig(env: Environment = process.env) {
    return { token: required(env, 'DISCORD_TOKEN') };
}

export function loadDeploymentConfig(env: Environment = process.env) {
    return {
        ...loadBotConfig(env),
        clientId: snowflake(env, 'CLIENT_ID'),
        guildId: snowflake(env, 'GUILD_ID'),
    };
}

export function loadReminderConfig(env: Environment = process.env) {
    // Validate the channel only for Friday delivery so a missing channel cannot stop voting DMs.
    const channelId = env.REMINDER_CHANNEL_ID?.trim();
    return {
        guildId: snowflake(env, 'GUILD_ID'),
        roleId: snowflake(env, 'GUILD_LEADER_ROLE_ID'),
        ...(channelId ? { channelId } : {}),
    };
}

function eveningTime(env: Environment, name: string): string {
    const value = env[name]?.trim() ?? '20:00';
    if (!/^(1[8-9]|2[0-2]):[0-5]\d$/.test(value)) {
        throw new DiagnosticError(`${name} must be an evening time between 18:00 and 22:59 (HH:MM).`);
    }
    return value;
}

export function reminderTimes(env: Environment = process.env) {
    return {
        fridayTime: eveningTime(env, 'FRIDAY_REMINDER_TIME'),
        mondayTime: eveningTime(env, 'MONDAY_REMINDER_TIME'),
    };
}

export function loadScheduleConfig(env: Environment = process.env) {
    const enabled = env.REMINDERS_ENABLED?.trim() || 'false';
    if (enabled !== 'true' && enabled !== 'false') {
        throw new DiagnosticError('REMINDERS_ENABLED must be true or false.');
    }
    if (enabled === 'false') return undefined;
    return {
        ...loadReminderConfig(env),
        ...reminderTimes(env),
    };
}

export function loadCommandAccessConfig(env: Environment = process.env) {
    const guildId = snowflake(env, 'GUILD_ID');
    const adminRoleId = snowflake(env, 'ADMIN_ROLE_ID');
    if (adminRoleId === guildId) throw new DiagnosticError('ADMIN_ROLE_ID must not be the @everyone role.');
    // Diagnostics stay available during setup. Missing leader configuration denies leader commands.
    const leaderRoleId = env.GUILD_LEADER_ROLE_ID?.trim();
    if (!leaderRoleId || leaderRoleId === guildId || !/^[1-9]\d{16,19}$/.test(leaderRoleId)) {
        return { guildId, adminRoleId };
    }
    return { guildId, adminRoleId, leaderRoleId };
}

/** Only completed voting cycles count toward this limit. */
export function loadRetentionCycles(env: Environment = process.env): number {
    const value = env.REMINDER_RETENTION_CYCLES?.trim() ?? '8';
    if (!/^[1-9]\d?$/.test(value) || Number(value) > 52) {
        throw new DiagnosticError('REMINDER_RETENTION_CYCLES must be a whole number from 1 to 52.');
    }
    return Number(value);
}
