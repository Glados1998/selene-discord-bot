/** Only use for application-authored diagnostics with no external values or secrets. */
export class DiagnosticError extends Error {}

const systemCodes = new Set([
    'EACCES',
    'EPERM',
    'EROFS',
    'ENOSPC',
    'ENOENT',
    'EIO',
    'EMFILE',
    'ENOTDIR',
    'ECONNRESET',
    'ECONNREFUSED',
    'ETIMEDOUT',
    'ENOTFOUND',
    'EAI_AGAIN',
    'TokenInvalid',
    'GuildMembersTimeout',
    'UND_ERR_CONNECT_TIMEOUT',
]);

// Discord errors may include interaction tokens in URLs, request bodies and stacks.
// Build a new diagnostic from allowed fields. Never serialize the original error.
export function describeError(error: unknown): string {
    if (error instanceof DiagnosticError) return error.message;
    if (!error || typeof error !== 'object') return 'Unknown error';
    const { code, status } = error as { code?: unknown; status?: unknown };
    const details: string[] = [];
    if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) {
        details.push(`HTTP ${status}`);
    }
    if (
        (typeof code === 'number' && Number.isSafeInteger(code) && code >= 0 && code <= 999999) ||
        (typeof code === 'string' && systemCodes.has(code))
    ) {
        details.push(`code ${code}`);
    }
    return details.join(', ') || (error instanceof SyntaxError ? 'Invalid data format' : 'Unknown error');
}

export function logError(context: string, error: unknown): void {
    console.error(`${context}: ${describeError(error)}`);
}
