import type { ToolArgs } from './types.js';
import { present } from './args.js';
import { createADFDocument } from './adf.js';
import { sanitizeString, validateISO8601 } from './validation.js';

const ESTIMATE_MODES = ['auto', 'leave', 'new'];

export function worklogPayload(input: Record<string, unknown>): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if (present(input.timeSpent)) payload.timeSpent = sanitizeString(input.timeSpent, 50, 'timeSpent');
  if (present(input.comment)) payload.comment = createADFDocument(input.comment);
  if (present(input.started)) payload.started = validateISO8601(input.started, 'started');
  return payload;
}

export function newWorklogPayload(input: unknown): Record<string, unknown> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new Error('worklog must be an object with timeSpent and optional started and comment');
  }
  const worklog = input as Record<string, unknown>;
  sanitizeString(worklog.timeSpent, 50, 'timeSpent');
  return worklogPayload({ ...worklog, comment: worklog.comment || undefined });
}

export function worklogParams(a: ToolArgs): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  if (present(a.adjustEstimate)) {
    const mode = sanitizeString(a.adjustEstimate, 10, 'adjustEstimate');
    if (!ESTIMATE_MODES.includes(mode)) {
      throw new Error(`adjustEstimate must be one of: ${ESTIMATE_MODES.join(', ')}`);
    }
    params.adjustEstimate = mode;
  }
  if (present(a.newEstimate) !== (params.adjustEstimate === 'new')) {
    throw new Error('newEstimate and adjustEstimate "new" must be used together');
  }
  if (present(a.newEstimate)) params.newEstimate = sanitizeString(a.newEstimate, 50, 'newEstimate');
  if (present(a.notifyUsers)) {
    if (typeof a.notifyUsers !== 'boolean') throw new Error('notifyUsers must be a boolean');
    params.notifyUsers = a.notifyUsers;
  }
  return params;
}
