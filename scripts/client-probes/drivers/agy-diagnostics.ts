import type { ProcessResult } from '../types.js';

const RPC_CODES = ['CANCELLED', 'UNKNOWN', 'INVALID_ARGUMENT', 'DEADLINE_EXCEEDED', 'NOT_FOUND', 'ALREADY_EXISTS', 'PERMISSION_DENIED', 'RESOURCE_EXHAUSTED', 'FAILED_PRECONDITION', 'ABORTED', 'OUT_OF_RANGE', 'UNIMPLEMENTED', 'INTERNAL', 'UNAVAILABLE', 'DATA_LOSS', 'UNAUTHENTICATED'];
const SYSTEM_CODES = ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT', 'EAI_AGAIN', 'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'EACCES', 'EPERM'];
const SIGNATURES: [string, RegExp][] = [
  ['geographic-restriction', /not (?:currently )?(?:available|supported) in (?:your|this) (?:country|region|location)|(?:country|region|location) is not supported|unsupported (?:country|region|location)/i],
  ['account-ineligible', /(?:account|user) (?:is |was )?not eligible|not eligible (?:for|to use)/i],
  ['authentication-required', /authentication required|not authenticated|unauthenticated|not logged in|sign in (?:is )?required/i],
  ['expired-credentials', /(?:token|credential|authentication).{0,30}expir(?:ed|ation)|invalid_grant/i],
  ['permission-denied', /permission[_ -]denied|access denied|forbidden/i],
  ['quota-exhausted', /quota.{0,40}(?:exceeded|exhausted)|(?:insufficient|not enough).{0,20}credits|credits.{0,20}(?:exhausted|depleted)/i],
  ['rate-limited', /rate limit|too many requests/i],
  ['model-unavailable', /model.{0,60}(?:not found|not available|unsupported|not supported|does not exist)/i],
  ['invalid-request', /invalid[_ -]argument|invalid request|bad request/i],
  ['timeout', /deadline[_ -]exceeded|timed? out|timeout/i],
  ['connection-refused', /connection refused|ECONNREFUSED/],
  ['connection-reset', /connection reset|ECONNRESET/],
  ['dns-failure', /no such host|ENOTFOUND|EAI_AGAIN|failed to resolve/i],
  ['tls-failure', /certificate.{0,30}(?:expired|invalid|unknown)|TLS handshake|x509:/i],
  ['server-unavailable', /service unavailable|server unavailable|UNAVAILABLE/],
  ['generation-failed', /generation failed|failed to generate|error generating|failed to get response|error getting response|failed to run (?:agent|cascade)/i],
  ['strict-tool-permission', /headless soft-deny tool confirmation|tool.{0,30}permission denied/i],
];

/** Never returns source messages, identifiers, URLs, prompts, or config values. */
export function diagnoseAgyFailure(events: Record<string, any>[], process: ProcessResult, log = '') {
  const texts: { source: string; text: string }[] = [];
  const structuredCodes = new Set<string>();
  const fieldShapes = new Set<string>();
  const statuses = new Set<string>();
  const safeStatus = new Set(['ERROR', 'SUCCESS', 'COMPLETED', 'CANCELLED', 'FAILED']);
  const errorKeys = ['error', 'errors', 'message', 'errorMessage', 'error_message', 'details', 'reason', 'status', 'code', 'statusCode', 'status_code', 'httpStatus', 'http_status', 'grpcStatus', 'grpc_status'];
  function visit(value: unknown, at: string, depth: number) {
    if (depth > 5 || value === null || value === undefined) return;
    if (typeof value === 'string') {
      fieldShapes.add(`${at}:string`); texts.push({ source: 'event', text: value });
      if ([...RPC_CODES, ...SYSTEM_CODES].includes(value)) structuredCodes.add(value);
    } else if (typeof value === 'number') {
      fieldShapes.add(`${at}:number`);
      if (/\.(?:code|statusCode|status_code|httpStatus|http_status)$/.test(at) && Number.isInteger(value) && value >= 400 && value <= 599) structuredCodes.add(`HTTP_${value}`);
      else if (/\.(?:grpcStatus|grpc_status)$/.test(at) && Number.isInteger(value) && value >= 1 && value <= 16) structuredCodes.add(`GRPC_${value}`);
    } else if (Array.isArray(value)) {
      fieldShapes.add(`${at}:array`); for (const child of value.slice(0, 8)) visit(child, at + '[]', depth + 1);
    } else if (typeof value === 'object') {
      fieldShapes.add(`${at}:object`);
      for (const key of errorKeys) if (Object.hasOwn(value, key)) visit((value as any)[key], at + '.' + key, depth + 1);
    }
  }
  for (const event of events) {
    if (event.event === 'result') {
      const status = event.result?.status;
      if (safeStatus.has(status)) statuses.add(status);
      if (status === 'ERROR' || status === 'FAILED') visit(event.result, 'result', 0);
    }
    if (event.event === 'error') visit(event, 'error-event', 0);
  }
  if (process.stderr) texts.push({ source: 'stderr', text: process.stderr });
  // The log may include user prompts: only error/warning lines are searched and
  // even their text is never returned. All findings are fixed known labels.
  const errorLines = log.split('\n').filter(line => /\b(?:error|failed|failure|fatal|warn|AGY_ERROR|PERMISSION_DENIED)\b/i.test(line));
  if (errorLines.length) texts.push({ source: 'log', text: errorLines.join('\n') });
  const signatures = new Map<string, Set<string>>();
  for (const { source, text } of texts) {
    for (const code of [...RPC_CODES, ...SYSTEM_CODES]) if (new RegExp(`\\b${code}\\b`).test(text)) structuredCodes.add(code);
    for (const match of text.matchAll(/(?:HTTP(?:\/\d(?:\.\d)?)?(?:\s+status(?:\s+code)?)?|status(?:\s+code)?|code)[\s:=\"']{1,12}([45]\d{2})\b/gi)) structuredCodes.add(`HTTP_${match[1]}`);
    for (const [label, pattern] of SIGNATURES) if (pattern.test(text)) {
      if (!signatures.has(label)) signatures.set(label, new Set());
      signatures.get(label)!.add(source);
    }
  }
  const terminalSignatures = [...signatures].filter(([, sources]) => sources.has('event')).map(([kind]) => kind);
  const backgroundOnlySignatures = [...signatures].filter(([, sources]) => sources.size === 1 && sources.has('log')).map(([kind]) => kind);
  return {
    processExitCode: process.code, timedOut: process.timedOut, truncated: process.truncated,
    initEvents: events.filter(event => event.event === 'init').length,
    errorEvents: events.filter(event => event.event === 'error').length,
    resultStatuses: [...statuses].sort(), codes: [...structuredCodes].sort(),
    terminalSignatures, backgroundOnlySignatures,
    signatures: [...signatures].map(([kind, sources]) => ({ kind, sources: [...sources].sort() })),
    errorFieldShapes: [...fieldShapes].sort(), logErrorLineCount: errorLines.length,
  };
}
