import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { reminderKinds, type ScheduledReminderKind } from './schedule.js';
import { recordNames, safeKey, writeRecord } from './storage.js';

export interface DeliveryReport {
    at: number;
    opens: number;
    kind: ScheduledReminderKind;
    source: 'manual' | 'scheduled';
    sent: number;
    skipped: number;
    suppressed: number;
    optedOut: number;
    failed: number;
    controlsFailed: number;
}

export const reportName =
    /^(\d+)-(\d{13})-([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.json$/;

function validReport(value: unknown, opens: number): value is DeliveryReport {
    const report = value as DeliveryReport | null;
    return (
        !!report &&
        report.opens === opens &&
        reminderKinds.includes(report.kind) &&
        (report.source === 'manual' || report.source === 'scheduled') &&
        [
            report.at,
            report.sent,
            report.skipped,
            report.suppressed,
            report.optedOut,
            report.failed,
            report.controlsFailed,
        ].every(count => Number.isSafeInteger(count) && count >= 0) &&
        report.controlsFailed <= report.sent
    );
}

/** One aggregate per completed run. No recipient lists, DM content or Discord errors. */
export class DeliveryHistory {
    constructor(private readonly directory: string) {}

    async save(guildId: string, report: DeliveryReport) {
        await writeRecord(this.directory, `${safeKey(guildId)}-${report.opens}-${randomUUID()}`, report);
    }

    async recent(guildId: string) {
        const reports: DeliveryReport[] = [];
        let unreadable = 0;
        for (const name of await recordNames(this.directory)) {
            const match = reportName.exec(name);
            if (!match || match[1] !== guildId) continue;
            try {
                const report: unknown = JSON.parse(await readFile(join(this.directory, name), 'utf8'));
                if (validReport(report, Number(match[2]))) reports.push(report);
                else unreadable++;
            } catch {
                unreadable++;
            }
        }
        reports.sort((a, b) => b.at - a.at);
        return { reports: reports.slice(0, 3), unreadable };
    }
}

export function formatReport(report: DeliveryReport): string {
    if (report.kind === 'preparation') {
        const outcome = report.sent ? 'posted' : report.skipped ? 'already attempted' : 'failed or uncertain';
        return `<t:${Math.floor(report.at / 1000)}:f> · Friday role ping (${report.source}) · ${outcome}`;
    }
    const kind = report.kind === 'final' ? 'Final' : 'Opening';
    return (
        `<t:${Math.floor(report.at / 1000)}:f> · ${kind} (${report.source})\n` +
        `${report.sent} sent · ${report.failed} failed or uncertain · ${report.skipped} already attempted · ` +
        `${report.optedOut} opted out · ${report.suppressed} voted or snoozed · ${report.controlsFailed} reaction setup failures`
    );
}
