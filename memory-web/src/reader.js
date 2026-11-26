import MarkdownIt from "markdown-it";

const md = new MarkdownIt({ html: false, linkify: false }).disable("image");
md.renderer.rules.heading_open = (tokens, i, options, env, renderer) => {
  const id = `section-${env.outline.length}`;
  env.outline.push({ id, title: tokens[i + 1].content });
  tokens[i].attrSet("id", id);
  return renderer.renderToken(tokens, i, options);
};
export function render(body) {
  const env = { outline: [] };
  return { html: md.render(body, env), outline: env.outline };
}

export function findMatches(docs, type, query) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  // Literal matching; user input never becomes a regex.
  return docs.flatMap(doc => {
    if (type && doc.type !== type) return [];
    const fields = [doc.title, doc.summary, ...doc.keywords, doc.name, doc.body];
    if (!terms.every(t => fields.some(f => f.toLowerCase().includes(t)))) return [];
    const source = terms.length ? [doc.body, ...doc.keywords, doc.summary, doc.title, doc.name]
      .find(f => terms.some(t => f.toLowerCase().includes(t))) : doc.title === doc.summary ? "" : doc.summary;
    const first = terms.length ? Math.min(...terms.map(t => source.toLowerCase().indexOf(t)).filter(i => i >= 0)) : 0;
    const start = Math.max(0, first - 22);
    const snippet = (start ? "…" : "") + source.slice(start, start + 96).trim() + (source.length > start + 96 ? "…" : "");
    return [{ doc, snippet }];
  });
}
