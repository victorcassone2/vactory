/**
 * Review bots write their comments in HTML. None of it is rendered: it is shown as text, except that what the
 * author folded stays folded, so that the comment itself is what is read first.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { describe, expect, it } from 'vitest';
import { htmlToText, plainLine, remarkHtmlAsText, unfoldedText } from '../src/lib/htmlAsText';

const html = (text: string) => renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm, remarkHtmlAsText] as any }, text)).replace(/\n/g, '');
/** What is on screen before anything is clicked. */
const onScreen = (text: string) => html(text).replace(/<details>(?:<summary>(.*?)<\/summary>)?.*?<\/details>/g, '[$1]');

/** A bot's reply as GitHub returns it: its working log folded, then the answer. */
const REPLY = ['<!-- generated -->', '', '<details>', '<summary>Analysis chain</summary>', '<dl>', '<dd>', '<br>', '', 'Script executed:', '', '```shell', 'echo "<details>" | head -80', '```', '', '---', '', '</dd>', '</dl>', '</details>', '', 'Understood. **Nothing** to change.', '', '<sub><i>From a bot.</i></sub>'].join('\n');

describe('what a comment folds', () => {
  it('stays folded under its summary, with the Markdown in it, and the rest is in sight', () => {
    expect(onScreen(REPLY)).toBe('[Analysis chain]<p>Understood. <strong>Nothing</strong> to change.</p><p>From a bot.</p>');
    expect(html(REPLY)).toMatch(/^<details><summary>Analysis chain<\/summary><p>Script executed:<\/p><pre><code class="language-shell">echo &quot;&lt;details&gt;&quot; \| head -80<\/code><\/pre><hr\/><\/details>/);
  });

  it('can be folds within folds, next to each other, in a quote, and in one piece of HTML', () => {
    expect(html('<details>\n<summary>A</summary>\n\none\n\n<details>\n<summary>B</summary>\n\ntwo\n\n</details>\n\nthree\n\n</details>\n<details><summary>C</summary>four</details>\n\nfive')).toBe(
      '<details><summary>A</summary><p>one</p><details><summary>B</summary><p>two</p></details><p>three</p></details><details><summary>C</summary><p>four</p></details><p>five</p>',
    );
    expect(html('> <details>\n> <summary>A</summary>\n>\n> one\n>\n> </details>\n\ntwo')).toBe('<blockquote><details><summary>A</summary><p>one</p></details></blockquote><p>two</p>');
  });

  it('is open where its author left it open', () => expect(html('<details open>\n<summary>A</summary>\n\none\n\n</details>')).toBe('<details open=""><summary>A</summary><p>one</p></details>'));

  it('loses nothing when it is never closed, or closed twice', () => {
    expect(html('<details>\n<summary>A</summary>\n\none')).toBe('<details><summary>A</summary><p>one</p></details>');
    expect(html('one\n\n</details>\n\ntwo')).toBe('<p>one</p><p>two</p>');
  });

  it('does not count towards the length of the comment', () => {
    expect(unfoldedText(REPLY.replace('---', 'log\n'.repeat(500)))).toBe('Analysis chain\nUnderstood. **Nothing** to change.\nFrom a bot.');
    expect(unfoldedText('<details open><summary>A</summary>\n\none\n\n</details>')).toBe('A\none');
    expect(unfoldedText(REPLY, false)).toBe('Understood. **Nothing** to change.\nFrom a bot.');
  });
});

it('no other HTML is rendered: tags go, their text and what images stand for stay', () => {
  expect(html('<details onclick="x()" ontoggle="y()">\n<summary onclick="x()"><script>z()</script><b>A</b></summary>\n\n<iframe src="https://x"></iframe>\n\n</details>')).toBe('<details><summary>z()A</summary></details>');
  expect(htmlToText('<picture><source srcset="x"><img width="72" alt="Minor" src="https://x"></picture> 1 &amp; <img src="https://x" alt="">2')).toBe('Minor 1 & 2');
});

it('a message on one line keeps the words, not Markdown’s marks: code names stay whole', () => {
  expect(plainLine('Good catch. Refunds go through `Refund#amount`, which reuses `cart_total`.')).toBe('Good catch. Refunds go through Refund#amount, which reuses cart_total.');
  expect(plainLine('## Summary\n\nIs **half to even** what _finance_ uses? See [the doc](https://x) and ![chart](https://y).\n- one\n> two\n\n| a | b |')).toBe('Summary Is half to even what finance uses? See the doc and chart. one two a b');
  expect(plainLine('2*3 and *very* ~~old~~')).toBe('2*3 and very old');
  expect(plainLine('<details><summary>Folded</summary>\n\nhidden\n</details>\nShown')).toBe('Shown');
});
