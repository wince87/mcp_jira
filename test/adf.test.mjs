import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adfToText, createADFDocument, parseInlineContent } from '../dist/adf.js';

const roundTrip = text => adfToText(createADFDocument(text));
const marksOf = text => parseInlineContent(text)
  .filter(node => node.marks)
  .map(node => [node.text, node.marks[0].type]);

test('nested lists keep their structure in both directions', () => {
  const text = '- a\n  - b\n    1. c\n    2. d\n  - e\n- f';
  const [list, ...rest] = createADFDocument(text).content;
  assert.equal(rest.length, 0);
  assert.equal(list.content.length, 2);
  const nested = list.content[0].content[1];
  assert.equal(nested.type, 'bulletList');
  assert.equal(nested.content.length, 2);
  assert.equal(nested.content[0].content[1].type, 'orderedList');
  assert.equal(roundTrip(text), text);
});

test('bullets nested under a numbered item round-trip', () => {
  const text = '1. a\n   - b\n2. c';
  assert.equal(roundTrip(text), text);
});

test('flat, dedented and mixed lists stay separate where they should', () => {
  assert.equal(roundTrip('- a\n- b'), '- a\n- b');
  assert.equal(roundTrip('  - a\n- b'), '- a\n- b');
  assert.equal(roundTrip('- a\n    - b\n  - c'), '- a\n  - b\n  - c');
  assert.deepEqual(createADFDocument('- a\n1. b').content.map(node => node.type), ['bulletList', 'orderedList']);
  assert.deepEqual(createADFDocument('- a\ntext\n  - b').content.map(node => node.type), ['bulletList', 'paragraph', 'bulletList']);
});

test('spaced asterisks stay plain text', () => {
  for (const text of ['2 * 3 * 4', '2 ** 3 ** 4']) assert.deepEqual(marksOf(text), []);
});

test('underscore emphasis is recognised at word boundaries only', () => {
  assert.deepEqual(marksOf('_it_ and __bold__, (_x_).'), [['it', 'em'], ['bold', 'strong'], ['x', 'em']]);
  for (const text of ['foo_bar_baz', '__init__.py', 'https://x.test/_foo_/bar', 'a _ b _ c']) {
    assert.deepEqual(marksOf(text), [], text);
  }
});

test('asterisk emphasis still works', () => {
  assert.deepEqual(marksOf('**b** *i* ~~s~~ `c*d*e`'), [['b', 'strong'], ['i', 'em'], ['s', 'strike'], ['c*d*e', 'code']]);
});

test('marked text with outer spaces from the Jira editor stays marked after a round-trip', () => {
  const doc = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [
    { type: 'text', text: 'bold ', marks: [{ type: 'strong' }] },
    { type: 'text', text: 'tail' },
  ] }] };
  assert.equal(adfToText(doc), '**bold** tail');
  assert.deepEqual(marksOf(adfToText(doc)), [['bold', 'strong']]);
});

test('a fenced block keeps its own indentation', () => {
  assert.equal(createADFDocument('```\n  a\n    b\n```').content[0].content[0].text, '  a\n    b');
  assert.equal(createADFDocument('  ```\n  a\n    b\n  ```').content[0].content[0].text, 'a\n  b');
});

test('a mention becomes an ADF node and leaves the rest of the text alone', () => {
  assert.deepEqual(parseInlineContent('Hi @[Іван Франко](557058:ab-1), see [doc](https://x.test)'), [
    { type: 'text', text: 'Hi ' },
    { type: 'mention', attrs: { id: '557058:ab-1', text: '@Іван Франко' } },
    { type: 'text', text: ', see ' },
    { type: 'text', text: 'doc', marks: [{ type: 'link', attrs: { href: 'https://x.test' } }] },
  ]);
});

test('mentions survive a round-trip and are ignored inside code', () => {
  assert.equal(roundTrip('- ping @[Ann](abc123) now'), '- ping @[Ann](abc123) now');
  assert.equal(parseInlineContent('`@[Ann](abc123)`')[0].type, 'text');
  assert.equal(parseInlineContent('@[site](https://x.test)').some(node => node.type === 'mention'), false);
});
