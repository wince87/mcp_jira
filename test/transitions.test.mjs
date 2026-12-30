import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startMock } from './mock-jira.mjs';
import { startServer } from './client.mjs';

let mock;
let server;

before(async () => {
  mock = await startMock();
  server = await startServer({ url: mock.url });
});

after(async () => {
  server?.stop();
  await mock?.stop();
});

beforeEach(() => mock.reset());

const writes = () => mock.requests.filter(r => r.method !== 'GET').map(r => `${r.method} ${r.path.replace('/rest/api/3', '')}`);
const transitionBody = () => mock.requests.find(r => r.method === 'POST' && r.path.endsWith('/transitions'))?.body;

test('worklog travels inside the transition request, without a separate worklog call', async () => {
  for (const [tool, target] of [['jira_update_issue', { issueKey: 'WORKLOG-1' }], ['jira_bulk_transition_issues', { issueKeys: ['WORKLOG-1'] }]]) {
    mock.reset();
    const result = await server.call(tool, { ...target, status: 'Done', worklog: { timeSpent: '30m' }, transitionFields: { resolution: { id: '1' } } });
    assert.ok(!result.isError, JSON.stringify(result));
    assert.deepEqual(writes(), ['POST /issue/WORKLOG-1/transitions']);
    assert.deepEqual(transitionBody(), {
      transition: { id: '31' },
      fields: { resolution: { id: '1' } },
      update: { worklog: [{ add: { timeSpent: '30m' } }] },
    });
  }
});

test('comment, worklog and transitionUpdate merge into one update block', async () => {
  await server.call('jira_update_issue', {
    issueKey: 'WORKLOG-1', status: 'Done', comment: 'Bye', worklog: { timeSpent: '1h' },
    transitionUpdate: { labels: [{ add: 'x' }], worklog: [{ add: { timeSpent: '5m' } }] },
  });
  const { update } = transitionBody();
  assert.deepEqual(Object.keys(update).sort(), ['comment', 'labels', 'worklog']);
  assert.deepEqual(update.worklog.map(op => op.add.timeSpent), ['5m', '1h']);
  assert.equal(update.comment[0].add.body.type, 'doc');
});

test('invalid transition input is rejected before anything is saved', async () => {
  const cases = [
    { worklog: {} },
    { worklog: '30m' },
    { worklog: { timeSpent: '30m', started: '2026-12-30' } },
    { transitionUpdate: { labels: 'x' } },
    { transitionUpdate: { labels: [] } },
    { transitionUpdate: { '../x': [{ add: 1 }] } },
  ];
  for (const extra of cases) {
    const result = await server.call('jira_update_issue', { issueKey: 'TEST-1', summary: 'New', status: 'To Do', ...extra });
    assert.equal(result.isError, true, JSON.stringify(extra));
  }
  assert.deepEqual(writes(), []);
});

test('transition-only input without a transition is refused instead of being ignored', async () => {
  for (const extra of [{ comment: 'x' }, { worklog: { timeSpent: '1h' } }, { transitionUpdate: { labels: [{ add: 'x' }] } }]) {
    const result = await server.call('jira_update_issue', { issueKey: 'TEST-1', summary: 'New', ...extra });
    assert.equal(result.isError, true);
  }
  assert.deepEqual(writes(), []);
});

test('fields are not saved when the transition is unavailable', async () => {
  const result = await server.call('jira_update_issue', { issueKey: 'TEST-1', summary: 'New', status: 'Nowhere' });
  assert.deepEqual(writes(), []);
  assert.equal(result.data.success, false);
  assert.equal(result.data.fieldsUpdated, false);
  assert.equal(result.data.transitionApplied, false);
  assert.match(result.data.warnings[0], /Back to backlog/);
});

test('a transition rejected after the fields were saved says so', async () => {
  const result = await server.call('jira_update_issue', { issueKey: 'WORKLOG-1', summary: 'New', status: 'Done' });
  assert.equal(result.isError, true);
  assert.deepEqual(writes(), ['PUT /issue/WORKLOG-1', 'POST /issue/WORKLOG-1/transitions']);
  assert.equal(result.data.fieldsUpdated, true);
  assert.equal(result.data.transitionApplied, false);
  assert.deepEqual(result.data.jiraErrors, ['Please Log Work']);
  assert.match(result.data.worklogHint, /timeSpent/);
});

test('rejected fields stop the transition, and a server error is reported as unknown', async () => {
  for (const [status, expected] of [[403, false], [500, 'unknown']]) {
    mock.reset();
    mock.respondOnce('PUT', '/rest/api/3/issue/TEST-1', status, { errorMessages: ['No'] });
    const result = await server.call('jira_update_issue', { issueKey: 'TEST-1', summary: 'New', status: 'To Do' });
    assert.equal(result.isError, true);
    assert.equal(result.data.fieldsUpdated, expected);
    assert.equal(result.data.transitionApplied, false);
    assert.deepEqual(writes(), ['PUT /issue/TEST-1']);
  }
});

test('a failed bulk transition carries the screen fields and the worklog hint', async () => {
  const result = await server.call('jira_bulk_transition_issues', { issueKeys: ['WORKLOG-1'], status: 'Done' });
  const [failure] = result.data.failed;
  assert.equal(failure.issueKey, 'WORKLOG-1');
  assert.equal(failure.error, 'Please Log Work');
  assert.equal(failure.transitionFields[0].fieldId, 'worklog');
  assert.match(failure.worklogHint, /timeSpent/);
});

test('the worklog hint is absent when the screen has no worklog field', async () => {
  const result = await server.call('jira_bulk_transition_issues', { issueKeys: ['TEST-1'], transitionId: '11' });
  const [failure] = result.data.failed;
  assert.equal(failure.missingRequired[0].fieldId, 'customfield_10016');
  assert.equal(failure.worklogHint, undefined);
});

test('unavailable transitions are listed only on request', async () => {
  const usual = await server.call('jira_list_transitions', { issueKey: 'TEST-1' });
  assert.ok(usual.data.transitions.every(t => !('isAvailable' in t)));
  const all = await server.call('jira_list_transitions', { issueKey: 'TEST-1', includeUnavailable: true });
  assert.deepEqual(all.data.transitions.map(t => [t.id, t.isAvailable]), [['11', true], ['21', true], ['41', false]]);
});

test('worklog tools pass estimate options as query parameters', async () => {
  const options = { adjustEstimate: 'leave', notifyUsers: false };
  await server.call('jira_add_worklog', { issueKey: 'TEST-1', timeSpent: '1h', ...options });
  await server.call('jira_update_worklog', { issueKey: 'TEST-1', worklogId: '40001', timeSpent: '1h', ...options });
  await server.call('jira_delete_worklog', { issueKey: 'TEST-1', worklogId: '40001', ...options });
  assert.equal(mock.requests.length, 3);
  for (const request of mock.requests) assert.deepEqual({ ...request.query }, { adjustEstimate: 'leave', notifyUsers: 'false' });
});

test('inconsistent estimate options are rejected', async () => {
  for (const options of [{ adjustEstimate: 'manual' }, { adjustEstimate: 'new' }, { newEstimate: '1h' }, { adjustEstimate: 'leave', newEstimate: '1h' }, { notifyUsers: 'no' }]) {
    const result = await server.call('jira_add_worklog', { issueKey: 'TEST-1', timeSpent: '1h', ...options });
    assert.equal(result.isError, true, JSON.stringify(options));
  }
  assert.deepEqual(writes(), []);
});
