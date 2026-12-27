import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DiagnosticError, logError } from '../errors.js';

export function safeKey(key: string): string {
    if (!/^[a-zA-Z0-9-]+$/.test(key)) throw new DiagnosticError('Invalid reminder state key.');
    return key;
}

// Flush the directory entry too. Windows does not support opening a directory for fsync.
export async function syncDirectory(directory: string): Promise<void> {
    if (process.platform === 'win32') return;
    const handle = await open(directory, 'r');
    try {
        await handle.sync();
    } finally {
        await handle.close();
    }
}

export async function writeRecord(directory: string, key: string, value: unknown): Promise<void> {
    const target = join(directory, `${safeKey(key)}.json`);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = `${target}.${randomUUID()}.tmp`;
    const file = await open(temporary, 'wx', 0o600);
    try {
        try {
            await file.writeFile(JSON.stringify(value));
            await file.sync();
        } finally {
            await file.close();
        }
        await rename(temporary, target);
    } catch (error) {
        await rm(temporary, { force: true });
        throw error;
    }
    // The replacement is visible now. A failed directory flush cannot undo it.
    try {
        await syncDirectory(directory);
    } catch (error) {
        logError('Record saved but directory flush failed', error);
    }
}

export async function recordNames(directory: string): Promise<string[]> {
    try {
        const entries = await readdir(directory, { withFileTypes: true });
        return entries.filter(entry => entry.isFile() && entry.name.endsWith('.json')).map(entry => entry.name);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
    }
}
