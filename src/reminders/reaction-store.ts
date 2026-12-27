/** Durable DM preferences, message ownership and cycle choices. Run one bot process per data directory. */
import { DiagnosticError } from '../errors.js';
import { mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export type ReminderChoice = 'voted' | 'snoozed';
export interface ActiveChoice {
    choice: ReminderChoice;
    messageId: string | null;
}
export interface ReminderMessage {
    guildId: string;
    userId: string;
    channelId: string;
    opens: number;
    closes: number;
    test: boolean;
    reactable?: boolean;
}

function safeKey(value: string): string {
    if (!/^[a-zA-Z0-9-]+$/.test(value)) throw new DiagnosticError('Invalid reminder state key.');
    return value;
}

export class ReactionStore {
    private readonly pending = new Map<string, Promise<void>>();
    constructor(private readonly directory: string) {}

    // Serialize user choices with the last check before delivery, including manual sends.
    async withRecipient<T>(guildId: string, userId: string, action: () => Promise<T>): Promise<T> {
        const key = `${guildId}-${userId}`;
        const previous = this.pending.get(key) ?? Promise.resolve();
        const current = previous.then(action);
        const settled = current.then(
            () => {},
            () => {},
        );
        this.pending.set(key, settled);
        try {
            return await current;
        } finally {
            if (this.pending.get(key) === settled) this.pending.delete(key);
        }
    }

    private async writeRecord(folder: string, key: string, value: unknown): Promise<void> {
        const directory = join(this.directory, folder);
        await mkdir(directory, { recursive: true });
        const target = join(directory, `${safeKey(key)}.json`);
        const temporary = `${target}.${randomUUID()}.tmp`;
        try {
            const file = await open(temporary, 'wx', 0o600);
            try {
                await file.writeFile(JSON.stringify(value));
                await file.sync();
            } finally {
                await file.close();
            }
            await rename(temporary, target);
        } finally {
            await rm(temporary, { force: true });
        }
    }

    // No cycle in this key. Existing leaders keep receiving DMs until they opt out.
    async remindersEnabled(guildId: string, userId: string): Promise<boolean> {
        const key = safeKey(`${guildId}-${userId}`);
        try {
            const value: unknown = JSON.parse(
                await readFile(join(this.directory, 'preferences', `${key}.json`), 'utf8'),
            );
            if (typeof value !== 'boolean') throw new DiagnosticError('Invalid reminder preference.');
            return value;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
            throw error;
        }
    }

    async setRemindersEnabled(guildId: string, userId: string, enabled: boolean): Promise<void> {
        await this.writeRecord('preferences', `${guildId}-${userId}`, enabled);
    }

    async bind(messageId: string, binding: ReminderMessage): Promise<void> {
        await this.writeRecord('messages', messageId, binding);
    }

    async messageIds(): Promise<string[]> {
        try {
            return (await readdir(join(this.directory, 'messages')))
                .filter(name => /^[a-zA-Z0-9-]+\.json$/.test(name))
                .map(name => name.slice(0, -5));
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
            throw error;
        }
    }

    async forgetMessage(messageId: string): Promise<void> {
        await rm(join(this.directory, 'messages', `${safeKey(messageId)}.json`), { force: true });
    }

    async message(messageId: string): Promise<ReminderMessage | undefined> {
        let value: unknown;
        try {
            value = JSON.parse(await readFile(join(this.directory, 'messages', `${safeKey(messageId)}.json`), 'utf8'));
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
            throw error;
        }
        const record = value as ReminderMessage | null;
        if (
            !record ||
            typeof record.guildId !== 'string' ||
            typeof record.userId !== 'string' ||
            typeof record.channelId !== 'string' ||
            !Number.isSafeInteger(record.opens) ||
            !Number.isSafeInteger(record.closes) ||
            record.closes <= record.opens ||
            typeof record.test !== 'boolean' ||
            (record.reactable !== undefined && typeof record.reactable !== 'boolean')
        ) {
            throw new DiagnosticError('Invalid stored reminder message.');
        }
        return record;
    }

    private choiceKey(guildId: string, userId: string, opens: number, choice: ReminderChoice): string {
        return safeKey(`${guildId}-${userId}-${opens}-${choice}`);
    }

    private selectionKey(guildId: string, userId: string, opens: number): string {
        return safeKey(`${guildId}-${userId}-${opens}`);
    }

    async activeChoice(guildId: string, userId: string, opens: number): Promise<ActiveChoice | undefined> {
        try {
            const value: unknown = JSON.parse(
                await readFile(
                    join(this.directory, 'selections', `${this.selectionKey(guildId, userId, opens)}.json`),
                    'utf8',
                ),
            );
            // A cleared selection also supersedes legacy flags after a restart.
            if (value === null) return undefined;
            const selection = value as ActiveChoice | undefined;
            if (
                !selection ||
                !['voted', 'snoozed'].includes(selection.choice) ||
                (selection.messageId !== null && typeof selection.messageId !== 'string')
            ) {
                throw new DiagnosticError('Invalid stored reminder selection.');
            }
            return selection;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        // Preserve existing choices from the previous version. If both flags exist,
        // the previous voted-first behavior remains until the user clears it.
        for (const choice of ['voted', 'snoozed'] as const) {
            try {
                await readFile(
                    join(this.directory, 'choices', `${this.choiceKey(guildId, userId, opens, choice)}.json`),
                );
                return { choice, messageId: null };
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            }
        }
        return undefined;
    }

    async choice(guildId: string, userId: string, opens: number): Promise<ReminderChoice | undefined> {
        return (await this.activeChoice(guildId, userId, opens))?.choice;
    }

    // Call mutations under withRecipient, shared with delivery and reaction processing.
    async saveChoice(
        guildId: string,
        userId: string,
        opens: number,
        choice: ReminderChoice,
        messageId: string | null = null,
    ): Promise<void> {
        await this.writeRecord('selections', this.selectionKey(guildId, userId, opens), { choice, messageId });
    }

    async clearChoice(guildId: string, userId: string, opens: number): Promise<void> {
        await this.writeRecord('selections', this.selectionKey(guildId, userId, opens), null);
    }
}

export const reactionStore = new ReactionStore('data/reminder-reactions');
