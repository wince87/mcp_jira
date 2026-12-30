import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMock } from './mock-jira.mjs';
import { startServer } from './client.mjs';

const SERVER_ENTRY = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js');
const API_TOKEN = 'test-token';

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

const MUTATING = new Set(['POST', 'PUT', 'DELETE']);

async function expectRejected(tool, args, reason) {
  const before = mock.requests.length;
  const result = await server.call(tool, args);
  const issued = mock.requests.slice(before);
  assert.equal(result.isError, true, `${reason}: expected the call to be rejected`);
  const writes = issued.filter(r => MUTATING.has(r.method));
  assert.deepStrictEqual(
    writes.map(r => `${r.method} ${r.path}`),
    [],
    `${reason}: rejected input must never reach a write endpoint`,
  );
  return result;
}

test('attachment upload path stays inside cwd', async () => {
  await expectRejected('jira_add_attachment', { issueKey: 'TEST-1', filePath: '/etc/passwd' }, 'path traversal on upload');
  await expectRejected('jira_add_attachment', { issueKey: 'TEST-1', filePath: '../../../../etc/passwd' }, 'relative traversal on upload');
});

test('attachment download path stays inside cwd', async () => {
  await expectRejected('jira_download_attachment', { attachmentId: '9001', savePath: '/etc/cron.d/pwn' }, 'path traversal on download');
});

test('attachments cannot be read from the home directory by default', async () => {
  const result = await expectRejected('jira_add_attachment', { issueKey: 'TEST-1', filePath: join(homedir(), '.ssh', 'id_rsa') }, 'home directory upload');
  assert.match(JSON.stringify(result), /JIRA_ATTACHMENT_DIRS/);
});

test('JIRA_ATTACHMENT_DIRS allows a directory but not symlinks leading out of it', async () => {
  const allowed = realpathSync(mkdtempSync(join(tmpdir(), 'jira-allowed-')));
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'jira-outside-')));
  const scoped = await startServer({ url: mock.url, env: { JIRA_ATTACHMENT_DIRS: allowed } });
  try {
    writeFileSync(join(allowed, 'ok.txt'), 'ok');
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    symlinkSync(join(outside, 'secret.txt'), join(allowed, 'link.txt'));
    symlinkSync(join(outside, 'created.txt'), join(allowed, 'dangling.txt'));
    symlinkSync(outside, join(allowed, 'dir'));

    const accepted = await scoped.call('jira_add_attachment', { issueKey: 'TEST-1', filePath: join(allowed, 'ok.txt') });
    assert.ok(!accepted.isError, JSON.stringify(accepted));

    mock.reset();
    for (const filePath of [join(allowed, 'link.txt'), join(allowed, 'dir', 'secret.txt'), join(`${allowed}-sibling`, 'x.txt')]) {
      const result = await scoped.call('jira_add_attachment', { issueKey: 'TEST-1', filePath });
      assert.equal(result.isError, true, `${filePath} must be rejected`);
    }
    for (const savePath of [join(allowed, 'dangling.txt'), join(allowed, 'dir', 'created.txt')]) {
      const result = await scoped.call('jira_download_attachment', { attachmentId: '9001', savePath });
      assert.equal(result.isError, true, `${savePath} must be rejected`);
    }
    assert.equal(mock.requests.length, 0, 'rejected paths must not reach Jira');
    assert.ok(!existsSync(join(outside, 'created.txt')));
  } finally {
    scoped.stop();
    rmSync(allowed, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('accountId is validated before reaching JQL or the API', async () => {
  await expectRejected('jira_get_user_issues', { accountId: '" OR 1=1 --' }, 'JQL injection via accountId');
  await expectRejected('jira_assign_issue', { issueKey: 'TEST-1', accountId: 'a b/../c' }, 'assignee accountId');
  await expectRejected('jira_add_watcher', { issueKey: 'TEST-1', accountId: 'bad id!' }, 'watcher accountId');
  await expectRejected('jira_remove_watcher', { issueKey: 'TEST-1', accountId: 'bad id!' }, 'watcher removal accountId');
});

test('projectKey is quoted inside generated JQL', async () => {
  await server.call('jira_get_user_issues', { accountId: '5b10a2844c20165700ede21g', projectKey: 'TEST' });
  const search = mock.requests.find(r => r.path === '/rest/api/3/search/jql');
  assert.ok(search, 'expected a JQL search request');
  assert.match(search.query.jql, /project = "TEST"/, 'projectKey must be quoted in JQL');
});

test('status filter cannot break out of the JQL string', async () => {
  await server.call('jira_get_user_issues', { accountId: '5b10a2844c20165700ede21g', status: 'To Do" OR "x"="x' });
  const search = mock.requests.find(r => r.path === '/rest/api/3/search/jql');
  assert.ok(search, 'expected a JQL search request');
  assert.ok(!/OR "x"="x"/.test(search.query.jql.replace(/\\"/g, '')), 'quotes in status must be escaped');
});

test('a trailing backslash cannot escape the closing JQL quote', async () => {
  await server.call('jira_get_user_issues', { accountId: '5b10a2844c20165700ede21g', status: 'Done\\' });
  const search = mock.requests.find(r => r.path === '/rest/api/3/search/jql');
  assert.ok(search, 'expected a JQL search request');
  assert.match(search.query.jql, /status = "Done\\\\"/, 'a backslash must be escaped before the quote, not left to escape it');
});

test('worklog start time must be ISO 8601 with offset', async () => {
  await expectRejected('jira_add_worklog', { issueKey: 'TEST-1', timeSpent: '1h', started: '2026-08-01' }, 'loose date');
  await expectRejected('jira_add_worklog', { issueKey: 'TEST-1', timeSpent: '1h', started: '2026-08-01T09:00:00Z' }, 'Z-terminated ISO');
});

test('path parameters reject slashes', async () => {
  const traversal = '../../admin';
  await expectRejected('jira_delete_comment', { issueKey: 'TEST-1', commentId: traversal }, 'commentId');
  await expectRejected('jira_update_comment', { issueKey: 'TEST-1', commentId: traversal, comment: 'x' }, 'commentId on update');
  await expectRejected('jira_delete_worklog', { issueKey: 'TEST-1', worklogId: traversal }, 'worklogId');
  await expectRejected('jira_get_filter', { filterId: traversal }, 'filterId');
  await expectRejected('jira_download_attachment', { attachmentId: traversal, savePath: 'x.png' }, 'attachmentId');
  await expectRejected('jira_view_attachment', { attachmentId: traversal }, 'attachmentId on view');
  await expectRejected('jira_link_issues', { inwardIssue: 'TEST-1', outwardIssue: 'TEST-2', linkType: traversal }, 'linkType');
  await expectRejected('jira_create_issue', { summary: 's', description: 'd', issueType: traversal }, 'issueType');
});

test('ids used in URLs cannot change the request path or query', async () => {
  for (const id of ['..', '.', '1?deleteSubtasks=true', '1#x', '%2e%2e']) {
    const cases = [
      ['jira_delete_comment', { issueKey: 'TEST-1', commentId: id }],
      ['jira_update_comment', { issueKey: 'TEST-1', commentId: id, comment: 'x' }],
      ['jira_delete_worklog', { issueKey: 'TEST-1', worklogId: id }],
      ['jira_update_worklog', { issueKey: 'TEST-1', worklogId: id, timeSpent: '1h' }],
      ['jira_delete_attachment', { attachmentId: id }],
      ['jira_view_attachment', { attachmentId: id }],
      ['jira_get_filter', { filterId: id }],
      ['jira_update_version', { versionId: id, name: 'x' }],
      ['jira_delete_version', { versionId: id }],
      ['jira_update_component', { componentId: id, name: 'x' }],
      ['jira_delete_component', { componentId: id }],
      ['jira_delete_issue_link', { linkId: id }],
      ['jira_delete_remote_link', { issueKey: 'TEST-1', linkId: id }],
    ];
    for (const [tool, args] of cases) {
      mock.reset();
      const result = await expectRejected(tool, args, `${tool} with id ${id}`);
      assert.match(JSON.stringify(result), /only letters, digits/, `${tool} must fail on the id itself`);
      assert.equal(mock.requests.length, 0, `${tool} must not send any request`);
    }
  }
});

test('issue keys accept digits and underscores in the project part', async () => {
  for (const issueKey of ['AB2-1', 'A_B-1']) {
    mock.reset();
    await server.call('jira_get_issue', { issueKey });
    assert.equal(mock.requests[0]?.path, `/rest/api/3/issue/${issueKey}`);
  }
  await expectRejected('jira_get_issue', { issueKey: '2AB-1' }, 'project key must start with a letter');
});

test('issue and project keys are validated', async () => {
  await expectRejected('jira_get_issue', { issueKey: 'not a key' }, 'issue key format');
  await expectRejected('jira_get_issue', { issueKey: '../../etc/passwd' }, 'issue key traversal');
  await expectRejected('jira_get_project_info', { projectKey: 'lower-case' }, 'project key format');
});

test('customFields cannot overwrite system fields', async () => {
  await expectRejected('jira_create_issue', { summary: 's', description: 'd', customFields: { summary: 'hijacked' } }, 'system field via customFields');
  await expectRejected('jira_create_issue', { summary: 's', description: 'd', customFields: { project: { key: 'OTHER' } } }, 'project via customFields');
});

test('error responses never leak the API token', async () => {
  const result = await server.call('jira_get_issue', { issueKey: 'MISSING-1' });
  const serialized = JSON.stringify(result);
  assert.equal(result.isError, true);
  assert.ok(!serialized.includes(API_TOKEN), 'API token must not appear in an error response');
  assert.ok(!serialized.toLowerCase().includes('authorization'), 'request headers must not appear in an error response');
});

test('server refuses to start without HTTPS', async () => {
  const child = spawn('node', [SERVER_ENTRY], {
    env: {
      PATH: process.env.PATH,
      JIRA_HOST: 'http://insecure.example.com',
      JIRA_EMAIL: 'test@example.com',
      JIRA_API_TOKEN: API_TOKEN,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const code = await new Promise(resolve => child.on('exit', resolve));
  assert.notEqual(code, 0, 'server must exit non-zero on plaintext JIRA_HOST');
  assert.match(stderr, /HTTPS/i);
});

test('server refuses to start without required credentials', async () => {
  const child = spawn('node', [SERVER_ENTRY], {
    env: { PATH: process.env.PATH, JIRA_HOST: 'https://example.atlassian.net' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const code = await new Promise(resolve => child.on('exit', resolve));
  assert.notEqual(code, 0, 'server must exit non-zero without JIRA_EMAIL');
  assert.match(stderr, /JIRA_EMAIL/);
});
