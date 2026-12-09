const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };

/** HTML comments, which GitHub never shows: bots keep markers in them. */
export const HTML_COMMENT = /<!--[\s\S]*?(-->|$)/g;

/** Raw HTML as plain text: comments and tags removed, the text between them and what images stand for kept. */
export const htmlToText = (html: string) =>
  html
    .replace(HTML_COMMENT, '')
    .replace(/<img\b[^<>]*?\salt="([^"<>]*)"[^<>]*>/gi, '$1')
    .replace(/<\/?[a-zA-Z][^<>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e: string) => ENTITIES[e]);
