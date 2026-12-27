/** Single registry used for both Discord registration and runtime dispatch. */
import { status } from './status.js';
import { reminderCheck } from './reminder-check.js';
import { reminderSend } from './reminder-send.js';
import { schedule } from './schedule.js';
import { reminders } from './reminders.js';
import { info } from './info.js';

export const commands = [
    ...[status, reminderCheck, reminderSend].map(command => ({ ...command, access: 'admin' as const })),
    { ...reminders, access: 'leader' as const },
    ...[schedule, info].map(command => ({ ...command, access: 'public' as const })),
];
