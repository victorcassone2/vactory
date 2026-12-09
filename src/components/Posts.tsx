/**
 * A conversation's messages, the way Vactory shows them everywhere: who wrote each and when, with an
 * avatar, the text as Markdown folded when long, or the whole message on one line. Monitor's pull request
 * discussions and a ticket's comments are both made of these.
 */
import { Bot } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { relativeTime } from '../lib/format';
import { plainLine, unfoldedText } from '../lib/htmlAsText';
import { Markdown } from './Markdown';

export interface PostData {
  author: string;
  bot?: boolean;
  you?: boolean;
  createdAt: string;
  body: string;
}

/** A face for each author: their initial on a color of their own, a robot for bots. No picture is fetched. */
export function Avatar({ m, small = false }: { m: Pick<PostData, 'author' | 'bot' | 'you'>; small?: boolean }) {
  const hue = [...m.author].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 5, 7);
  return (
    <span className={`avatar ${small ? 'small' : ''} ${m.you ? 'you' : m.bot ? 'bot' : `tint-${hue}`}`} aria-hidden>
      {m.bot ? <Bot size={small ? 11 : 14} /> : m.author.slice(0, 1).toUpperCase()}
    </span>
  );
}

/** When it was written, exactly on hover; a link to the message when it has one. */
export function PostTime({ at, url }: { at: string; url?: string }) {
  const when = at ? relativeTime(Date.parse(at)) : '';
  const title = at ? new Date(at).toLocaleString() : undefined;
  return url ? (
    <a className="small post-time" href={url} target="_blank" rel="noopener noreferrer" title={`${title} · Open in Linear`}>
      <time dateTime={at}>{when}</time>
    </a>
  ) : (
    <time className="small" dateTime={at} title={title}>
      {when}
    </time>
  );
}

/**
 * One message in full. `labels`: after the name (e.g. "via Slack"); `time`: in place of when it was
 * written (e.g. "Sending…"); `children`: below the text.
 */
export function PostView({ m, fresh = false, labels, time, linearImages = false, className = '', children }: { m: PostData; fresh?: boolean; labels?: ReactNode; time?: ReactNode; linearImages?: boolean; className?: string; children?: ReactNode }) {
  return (
    <div className={`post ${className}`}>
      <Avatar m={m} />
      <div className="post-main">
        <div className="post-head">
          <b>{m.author}</b>
          {m.bot ? <span className="bot-label">Bot</span> : null}
          {m.you ? <span className="small">you</span> : null}
          {labels}
          {fresh ? <span className="new-label">New</span> : null}
          <span className="spacer" />
          {time ?? <PostTime at={m.createdAt} />}
        </div>
        <CommentBody text={m.body} linearImages={linearImages} />
        {children}
      </div>
    </div>
  );
}

/** A message in one line: who, what it begins with, when. */
export function PostLine({ m, text }: { m: PostData; text?: string }) {
  return (
    <>
      <Avatar m={m} small />
      <b>{m.author}</b>
      <span className="post-excerpt">{text ?? plainLine(m.body)}</span>
      <time className="small">{m.createdAt ? relativeTime(Date.parse(m.createdAt)) : ''}</time>
    </>
  );
}

/** A message's text as Markdown, raw HTML reduced to its text, folded after about 12 lines (M-D11), not counting what its author folded. */
export function CommentBody({ text, linearImages = false }: { text: string; linearImages?: boolean }) {
  const [open, setOpen] = useState(false);
  const visible = unfoldedText(text);
  if (!visible) return null;
  const long = visible.split('\n').length > 12 || visible.length > 1200;
  return (
    <>
      {/* Unfolding a part of it is asking to see it: not cut off with the rest. */}
      <div className={`comment-body ${long && !open ? 'folded' : ''}`} onClick={(e) => (e.target as Element).closest('summary') && setOpen(true)}>
        <Markdown text={text} htmlAsText linearImages={linearImages} />
      </div>
      {long ? (
        <button className="link" onClick={() => setOpen(!open)}>
          {open ? 'Fold' : 'Show all'}
        </button>
      ) : null}
    </>
  );
}
