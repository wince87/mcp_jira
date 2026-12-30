export const PRIORITY_SCHEMA = {
  type: 'string',
  description: 'Priority id (preferred) or name. Names are localized on non-English instances and only the canonical English name works — pass the id from jira_get_priorities or jira_get_create_fields. A localized name is matched against the allowed values and converted to an id automatically.',
} as const;

export const CUSTOM_FIELDS_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  description: 'Custom field values keyed by field ID (customfield_NNNNN). Use the shape the field expects: single-select { "id": "10001" } or { "value": "X" }; multi-select [ { "id": "10001" } ]; user { "accountId": "..." }; text "string". Rich-text (schema.type "doc") fields accept a plain Markdown string and are converted to ADF automatically. Call jira_get_create_fields for ids and allowed values.',
} as const;

export const COMMON_ISSUE_FIELDS_SCHEMA = {
  labels: { type: 'array', items: { type: 'string' }, description: 'Labels. Sent only when provided.' },
  versions: { type: 'array', items: { type: 'string' }, description: 'Affects versions, by name or numeric id (ids are used verbatim). Required on many Bug screens. List them with jira_get_project_versions.' },
  fixVersions: { type: 'array', items: { type: 'string' }, description: 'Fix versions, by name or numeric id. List them with jira_get_project_versions.' },
  components: { type: 'array', items: { type: 'string' }, description: 'Components, by name or numeric id. List them with jira_get_project_components.' },
  assignee: { type: 'string', description: 'Assignee accountId (not email). Resolve via jira_search_users or jira_get_myself.' },
  reporter: { type: 'string', description: 'Reporter accountId (not email). Requires the Modify Reporter permission.' },
  dueDate: { type: 'string', description: 'Due date as YYYY-MM-DD.' },
  timetracking: {
    type: 'object',
    properties: {
      originalEstimate: { type: 'string', description: 'Jira duration, e.g. "3h 30m", "2d".' },
      remainingEstimate: { type: 'string', description: 'Jira duration, e.g. "1h".' },
    },
    description: 'Time tracking estimates.',
  },
  customFields: CUSTOM_FIELDS_SCHEMA,
  customFieldsMarkdown: {
    type: 'object',
    additionalProperties: { type: 'string' },
    description: 'Rich-text custom fields keyed by field ID, values as Markdown strings converted to ADF. Use when the field type is "doc" and you want the conversion to be explicit.',
  },
} as const;

export const MARKDOWN_MENTION_HINT = 'Mention a person with @[Name](accountId); get the accountId from jira_search_users.';

export const WORKLOG_OPTIONS_SCHEMA = {
  adjustEstimate: { type: 'string', enum: ['auto', 'leave', 'new'], description: 'How the remaining estimate changes. "auto" (Jira default) adjusts it by the logged time, "leave" keeps it, "new" sets it to newEstimate.' },
  newEstimate: { type: 'string', description: 'New remaining estimate, e.g. "2d", "3h". Required with adjustEstimate "new" and only allowed there.' },
  notifyUsers: { type: 'boolean', description: 'Whether watchers are notified by email. Jira default is true.' },
} as const;

export const TRANSITION_INPUT_SCHEMA = {
  transitionFields: { type: 'object', additionalProperties: true, description: 'Fields required by the transition screen, keyed by field ID (e.g. { "customfield_10016": 3, "resolution": { "id": "10000" } }). Call jira_list_transitions with includeFields to see what a transition requires.' },
  transitionUpdate: { type: 'object', additionalProperties: { type: 'array', items: { type: 'object' } }, description: 'Raw Jira "update" operations sent with the transition, keyed by field ID, e.g. { "labels": [ { "add": "released" } ] }. For fields Jira accepts only through update. Values are sent as is, so rich text must already be ADF.' },
  worklog: {
    type: 'object',
    properties: {
      timeSpent: { type: 'string', description: 'Jira duration, e.g. "30m", "2h 30m".' },
      started: { type: 'string', description: 'ISO 8601 with millis and offset, e.g. "2024-01-15T09:00:00.000+0000". Defaults to now.' },
      comment: { type: 'string', description: 'Worklog comment in Markdown.' },
    },
    required: ['timeSpent'],
    description: 'Time logged as part of the transition itself. Needed when a workflow validator asks to log work: a separate jira_add_worklog call does not satisfy it.',
  },
} as const;
