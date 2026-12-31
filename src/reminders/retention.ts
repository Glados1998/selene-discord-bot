import { lstat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { logError } from '../errors.js';
import { reportName } from './history.js';
import { latestCycleClosing, retentionBoundary, votingWindow } from './schedule.js';
import { recordNames } from './storage.js';

// Match only formats written by this bot, including prior Friday slots and migrated choice flags.
const dm = /^(\d+)-dm-(\d{13})-(?:preparation|voting-open|final)-\d+\.json$/;
const announcement = /^(\d+)-channel-(\d{13})-preparation\.json$/;
const slot = /^(\d+)-(\d{4}-\d{2}-\d{2})-(preparation|voting-open|final)\.json$/;
const selection = /^(?:preview-(\d+)-\d+|(\d+))-\d+-(\d{13})\.json$/;
const legacy = /^(\d+)-\d+-(\d{13})-(?:voted|snoozed)\.json$/;

function claimOpening(name: string, guildId: string) {
    const recipient = dm.exec(name) ?? announcement.exec(name);
    if (recipient?.[1] === guildId) return Number(recipient[2]);
    const scheduled = slot.exec(name);
    if (!scheduled || scheduled[1] !== guildId) return;
    const day = new Date(`${scheduled[2]}T12:00:00Z`);
    const weekday = scheduled[3] === 'preparation' ? 5 : scheduled[3] === 'final' ? 1 : 0;
    if (day.getUTCDay() !== weekday || day.toISOString().slice(0, 10) !== scheduled[2]) return;
    return votingWindow(day).opens.getTime();
}

function opening(folder: string, name: string, guildId: string) {
    if (folder === 'claims') return claimOpening(name, guildId);
    if (folder === 'selections') {
        const match = selection.exec(name);
        if (match && (match[1] ?? match[2]) === guildId) return Number(match[3]);
        return;
    }
    const match = (folder === 'history' ? reportName : legacy).exec(name);
    if (match?.[1] === guildId) return Number(match[2]);
}

/** The preview and scheduled pass share the exact same guild and cycle filters. */
export async function maintainHistory(
    guildId: string,
    now: Date,
    cycles: number,
    mode: 'preview' | 'prune',
    root = 'data',
) {
    const boundary = retentionBoundary(now, cycles);
    const counts = { claims: 0, history: 0, choices: 0, selections: 0 };
    const folders = {
        claims: 'reminder-deliveries',
        history: 'reminder-deliveries/history',
        choices: 'reminder-reactions/choices',
        selections: 'reminder-reactions/selections',
    };
    let failures = 0;
    const checked = new Map<number, boolean>();
    for (const folder of Object.keys(folders) as (keyof typeof folders)[]) {
        const directory = join(root, folders[folder]);
        try {
            // Do not follow symlinked state directories outside the volume.
            let path = root;
            for (const part of ['.', ...folders[folder].split('/')]) {
                path = join(path, part);
                if (!(await lstat(path)).isDirectory()) throw new Error('Invalid state directory');
            }
            for (const name of await recordNames(directory)) {
                const opens = opening(folder, name, guildId);
                if (opens === undefined || opens >= boundary.getTime()) continue;
                if (!checked.has(opens)) checked.set(opens, votingWindow(new Date(opens)).opens.getTime() === opens);
                if (!checked.get(opens)) continue;
                try {
                    if (mode === 'prune') await unlink(join(directory, name));
                    counts[folder]++;
                } catch (error) {
                    failures++;
                    logError(`Could not prune old ${folder} record`, error);
                }
            }
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
            failures++;
            logError(`Could not scan ${folder} for retention`, error);
        }
    }
    return { boundary, counts, failures };
}

/** Run once on startup and at Tuesday close, retrying failed scans hourly. */
export function createRetention(guildId: string, cycles: number, root = 'data') {
    let checked: number | undefined;
    let retryAfter = 0;
    return async (now: Date) => {
        const closing = latestCycleClosing(now).getTime();
        if (checked === closing && now.getTime() < retryAfter) return;
        const result = await maintainHistory(guildId, now, cycles, 'prune', root);
        checked = closing;
        retryAfter = result.failures ? now.getTime() + 3_600_000 : Infinity;
        console.log('Reminder history retention', result);
    };
}
