import type { AxiosError } from 'axios';
import type { CreateMetaField, JiraTransition, ToolArgs } from './types.js';
import { jiraApi } from './http.js';
import { JiraDiagnosticError } from './errors.js';
import { present } from './args.js';
import { createADFDocument } from './adf.js';
import { collectDiagnostics, convertDocFields, describeMetaField, metaFieldId } from './meta.js';
import { sanitizeString, validateFieldMap, validateUpdateOperations } from './validation.js';
import { newWorklogPayload } from './worklog.js';

const WORKLOG_HINT = 'The transition screen has a worklog field and no time was sent. Jira reports it as optional even when a workflow validator requires it, and a separate jira_add_worklog call does not count: pass worklog: { "timeSpent": "30m" } with the transition.';

export interface TransitionPayload {
  fields?: Record<string, unknown>;
  update?: Record<string, Record<string, unknown>[]>;
}

export async function buildTransitionPayload(a: ToolArgs): Promise<TransitionPayload> {
  const payload: TransitionPayload = {};
  if (present(a.transitionFields)) {
    payload.fields = await convertDocFields(validateFieldMap(a.transitionFields, 'transitionFields'), null);
  }

  const update = present(a.transitionUpdate) ? validateUpdateOperations(a.transitionUpdate, 'transitionUpdate') : {};
  if (present(a.comment)) {
    const body = createADFDocument(sanitizeString(a.comment, 5000, 'comment'));
    update.comment = [...(update.comment ?? []), { add: { body } }];
  }
  if (present(a.worklog)) {
    update.worklog = [...(update.worklog ?? []), { add: newWorklogPayload(a.worklog) }];
  }
  if (Object.keys(update).length > 0) payload.update = update;
  return payload;
}

export function resolveTransition(
  transitions: JiraTransition[],
  wanted: { id?: string | null; status?: string | null },
): JiraTransition | undefined {
  if (wanted.id) {
    return transitions.find(t => t.id === wanted.id);
  }
  if (!wanted.status) return undefined;
  const needle = wanted.status.trim().toLowerCase();
  return transitions.find(t => (t.to?.name ?? '').trim().toLowerCase() === needle)
    ?? transitions.find(t => (t.name ?? '').trim().toLowerCase() === needle);
}

export function describeTransitions(transitions: JiraTransition[]): string {
  return transitions.map(t => `${t.name} -> ${t.to?.name ?? '?'} (id ${t.id})`).join(', ');
}

export async function fetchTransitions(issueKey: string): Promise<JiraTransition[]> {
  const response = await jiraApi.get(`/issue/${issueKey}/transitions`);
  return response.data.transitions ?? [];
}

export async function fetchTransitionFields(issueKey: string, transitionId: string): Promise<CreateMetaField[] | null> {
  try {
    const response = await jiraApi.get(`/issue/${issueKey}/transitions`, { params: { expand: 'transitions.fields', transitionId } });
    const transitions: (JiraTransition & { fields?: Record<string, CreateMetaField> })[] = response.data.transitions ?? [];
    const raw = transitions.find(t => t.id === transitionId)?.fields;
    if (!raw) return null;
    return Object.entries(raw).map(([fieldId, field]) => ({ ...field, fieldId }));
  } catch {
    return null;
  }
}

export async function postTransition(issueKey: string, transitionId: string, payload: TransitionPayload): Promise<void> {
  try {
    await jiraApi.post(`/issue/${issueKey}/transitions`, { transition: { id: transitionId }, ...payload });
  } catch (error) {
    const axiosError = error as AxiosError;
    if (axiosError.response?.status !== 400) throw error;
    const fields = await fetchTransitionFields(issueKey, transitionId);
    if (!fields) throw error;
    const hint = `Transition screen for ${issueKey}. Pass the fields it requires via transitionFields.`;
    const diagnostics = collectDiagnostics(payload.fields ?? {}, { issueType: { id: transitionId }, fields }, error, hint) ?? {};
    if (fields.some(field => metaFieldId(field) === 'worklog') && !payload.update?.worklog) {
      diagnostics.worklogHint = WORKLOG_HINT;
    }
    diagnostics.transitionFields = fields.map(describeMetaField);
    throw new JiraDiagnosticError(error, diagnostics);
  }
}
