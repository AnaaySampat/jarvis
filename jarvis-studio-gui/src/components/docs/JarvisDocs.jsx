// JarvisDocs.jsx — ☰ ▸ Docs: how to use JARVIS, in the app. A searchable list of topics by
// section, each opening as an article (docsContent.js, drawn by DocumentView) with requests
// to try, which go to JARVIS as if typed, and related topics.
import { useMemo, useState } from "react";
import Sheet, { ActionRow, Group } from "../Sheet";
import Icon from "../Icon";
import { DocumentView } from "../Markdown";
import { DOC_SECTIONS, docById, searchDocs } from "./docsContent";
import "../artifacts.css";
import "./docs.css";

function ArticleRow({ article, onOpen }) {
  return (
    <ActionRow
      icon={article.section.icon}
      title={article.title}
      desc={article.summary}
      onClick={() => onOpen(article.id)}
    />
  );
}

/** `onTry(text)`: ask JARVIS the example (the sheet closes first). */
export default function JarvisDocs({ open, onClose, onTry }) {
  const [articleId, setArticleId] = useState(null);
  const [query, setQuery] = useState("");
  const results = useMemo(() => (query.trim() ? searchDocs(query) : null), [query]);
  if (!open) return null;
  const close = () => {
    setArticleId(null);
    onClose();
  };
  const article = articleId ? docById(articleId) : null;

  if (article) {
    return (
      <Sheet
        key={article.id}
        open
        title={article.title}
        onClose={close}
        onBack={() => setArticleId(null)}
        backLabel="Docs"
        className="docs-sheet"
      >
        <div className="sp-page docs-article">
          <p className="docs-crumb">
            <Icon name={article.section.icon} size={14} />
            {article.section.title}
          </p>
          <DocumentView text={article.body} />
          {article.tryIt?.length > 0 && onTry && (
            <Group title="Try it">
              {article.tryIt.map((text) => (
                <ActionRow
                  key={text}
                  icon="play"
                  title={`“${text}”`}
                  desc="Ask JARVIS now"
                  onClick={() => {
                    close();
                    onTry(text);
                  }}
                />
              ))}
            </Group>
          )}
          {article.related?.length > 0 && (
            <Group title="Related">
              {article.related
                .map(docById)
                .filter(Boolean)
                .map((a) => (
                  <ArticleRow key={a.id} article={a} onOpen={setArticleId} />
                ))}
            </Group>
          )}
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet
      key="index"
      open
      title="JARVIS Docs"
      sub="How to use everything JARVIS can do"
      onClose={close}
      className="docs-sheet"
    >
      <div className="sp-page">
        <label className="sp-search docs-search">
          <Icon name="search" size={16} />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search the docs…"
            aria-label="Search the docs"
          />
        </label>
        {results && results.length === 0 && (
          <p className="sp-none">Nothing in the docs matches “{query}”. Try fewer words.</p>
        )}
        {results && results.length > 0 && (
          <Group title={results.length === 1 ? "1 topic" : `${results.length} topics`}>
            {results.map((a) => (
              <ArticleRow key={a.id} article={a} onOpen={setArticleId} />
            ))}
          </Group>
        )}
        {!results &&
          DOC_SECTIONS.map((section) => (
            <Group key={section.id} title={section.title}>
              {section.articles.map((a) => (
                <ArticleRow key={a.id} article={{ ...a, section }} onOpen={setArticleId} />
              ))}
            </Group>
          ))}
      </div>
    </Sheet>
  );
}
