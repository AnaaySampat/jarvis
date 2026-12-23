/* Help.jsx — how to use JARVIS, in the app: the articles of docsContent.js by subject, or by
   words. An article's examples can be sent from here, as if they were typed. */
import { useState } from "react";
import { DOC_SECTIONS, docById, searchDocs } from "../../components/docs/docsContent";
import { DocumentView } from "../../components/Markdown";
import { Head, Row, Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import "../../components/artifacts.css";
import { curly } from "./wording";
import "./settings.css";

export default function HelpPage({ nav, go: goSettings, onTry, onClose }) {
  const [query, setQuery] = useState("");
  // Pages on each other: "section:talking", "article:voice".
  const [stack, setStack] = useState([]);
  const go = (page) => setStack([...stack, page]);
  const back = () => setStack(stack.slice(0, -1));
  const words = query.trim();
  const found = words ? searchDocs(words) : null;
  const articles = (list) =>
    list.map((a) => (
      <Row
        key={a.id}
        title={curly(a.title)}
        sub={curly(a.summary)}
        onClick={() => go(`article:${a.id}`)}
      />
    ));
  return (
    <>
      <Sheet open title="Help" onClose={onClose}>
        <label className="pg-field st-search">
          <input
            type="search"
            aria-label="Search Help"
            placeholder="What do you want to know?"
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {found ? (
          found.length ? (
            articles(found)
          ) : (
            <Voice>{`I have nothing about “${words}”. Try fewer words, or just ask me.`}</Voice>
          )
        ) : (
          <>
            <Row title="Things to say" sub="Press one to try it" onClick={nav.ideas} />
            {DOC_SECTIONS.map((s) => (
              <Row
                key={s.id}
                title={curly(s.title)}
                sub={curly(s.articles[0].title) + (s.articles.length > 1 ? ", and more" : "")}
                onClick={() =>
                  go(s.articles.length > 1 ? `section:${s.id}` : `article:${s.articles[0].id}`)
                }
              />
            ))}
            <Row
              title="Check my setup"
              sub="I look for what’s broken and offer the fix"
              onClick={() => goSettings("check")}
            />
          </>
        )}
      </Sheet>
      {stack.map((page, i) => {
        const [kind, id] = page.split(":");
        if (kind === "section") {
          const s = DOC_SECTIONS.find((x) => x.id === id);
          return (
            <Sheet key={`${i} ${page}`} open title={curly(s.title)} onClose={back}>
              {articles(s.articles)}
            </Sheet>
          );
        }
        const a = docById(id);
        return (
          // The article's own first line is its title.
          <Sheet key={`${i} ${page}`} open title={curly(a.section.title)} onClose={back}>
            <DocumentView className="st-article" text={curly(a.body)} />
            {a.tryIt?.length > 0 && <Head>Try it now</Head>}
            {a.tryIt?.map((text) => (
              <Row
                key={text}
                say
                title={curly(text)}
                onClick={() => {
                  nav.home();
                  onTry(text);
                }}
              />
            ))}
            {a.related?.length > 0 && <Head>Goes with this</Head>}
            {articles((a.related ?? []).map(docById).filter(Boolean))}
          </Sheet>
        );
      })}
    </>
  );
}
