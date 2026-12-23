/* Reading.jsx — "Read to me": a text in pages, read aloud one at a time; turned by hand, or by a
   gesture when the camera is on. */
import { useEffect, useRef, useState } from "react";
import { Acts, Head, Note, Row, Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import { readerPages } from "../../gestures/engine";
import { cannotRun } from "../../gestures/presentation";
import { documentId } from "../../gestures/storage";
import { AskLine, Needs, Sure } from "./parts";
import { Said } from "./Said";

const MAX = 30000; // what the config keeps (engine.ts)

export default function ReadingPage({ controls, onClose }) {
  const { config, page, history } = controls;
  const [writing, setWriting] = useState(false);
  const [about, setAbout] = useState(null); // the bookmark a sheet is about
  const [naming, setNaming] = useState(null);
  const [removing, setRemoving] = useState(null);
  const body = useRef(null);
  const pages = readerPages(config.reader);
  const empty = !pages.length;
  // Where the "scroll" gestures scroll (useGestureModes.js).
  useEffect(() => {
    if (body.current) body.current.dataset.gestureReader = "panel";
  });
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [page, config.reader]);

  if (empty || writing)
    return (
      <Write
        controls={controls}
        onClose={() => (writing ? setWriting(false) : onClose())}
        onDone={() => setWriting(false)}
      />
    );

  const reading = history.some((h) => h.action === "reader.speak" && h.state === "pending");
  const mine = controls.bookmarks.filter((b) => b.documentId === documentId(config.reader));
  const off = (action) => cannotRun(controls, action);
  return (
    <Sheet
      open
      title="Read to me"
      onClose={onClose}
      bodyRef={body}
      action={{
        label: reading ? "Stop reading" : "Read this page aloud",
        disabled: !reading && off("reader.speak"),
        onClick: () => controls.act(reading ? "voice.stop" : "reader.speak"),
      }}
      actions={
        <button
          type="button"
          className="pg-tool"
          disabled={off("reader.bookmark")}
          onClick={() => controls.act("reader.bookmark")}
        >
          Bookmark
        </button>
      }
    >
      {pages.length > 1 && (
        <div className="st-turn">
          <button
            type="button"
            data-gesture-safe="true"
            disabled={off("reader.previous")}
            onClick={() => controls.act("reader.previous")}
          >
            Page before
          </button>
          <span role="status">{`${page + 1} of ${pages.length}`}</span>
          <button
            type="button"
            data-gesture-safe="true"
            disabled={off("reader.next")}
            onClick={() => controls.act("reader.next")}
          >
            Next page
          </button>
        </div>
      )}
      <p className="st-page">{pages[page]}</p>
      <Said controls={controls} />
      {mine.length > 0 && <Head>Bookmarks</Head>}
      {mine.map((b) => (
        <Row
          key={b.at}
          title={b.name || `Page ${b.page + 1}`}
          sub={b.name ? `Page ${b.page + 1}` : b.excerpt}
          onClick={() => setAbout(b)}
        />
      ))}
      <button type="button" className="pg-link pg-g3" onClick={() => setWriting(true)}>
        Change the text
      </button>
      <Sheet
        open={Boolean(about)}
        low
        title={about?.name || `Page ${(about?.page ?? 0) + 1}`}
        onClose={() => setAbout(null)}
      >
        <Acts>
          <button
            type="button"
            className="pg-main"
            onClick={() => {
              controls.selectPage(about.page);
              setAbout(null);
            }}
          >
            Go to it
          </button>
        </Acts>
        <Row
          title="Give it a name"
          onClick={() => {
            setNaming(about);
            setAbout(null);
          }}
        />
        <Row
          title="Remove it"
          stop
          onClick={() => {
            setRemoving(about);
            setAbout(null);
          }}
        />
      </Sheet>
      <AskLine
        open={Boolean(naming)}
        title="What do you call it?"
        label="Name"
        start={naming?.name || ""}
        max={80}
        done="Save"
        onDone={(name) => controls.renameBookmark(naming.at, name)}
        onClose={() => setNaming(null)}
      />
      <Sure
        open={Boolean(removing)}
        title="Remove this bookmark?"
        go="Remove it"
        onGo={() => controls.removeBookmark(removing.at)}
        onClose={() => setRemoving(null)}
      >
        {`Page ${(removing?.page ?? 0) + 1} stays in the text. Only the mark goes.`}
      </Sure>
    </Sheet>
  );
}

function Write({ controls, onClose, onDone }) {
  const [text, setText] = useState(controls.config.reader);
  const over = text.length - MAX;
  return (
    <Sheet
      open
      title={controls.config.reader ? "Change the text" : "Read to me"}
      onClose={onClose}
      action={{
        label: "Use this text",
        go: true,
        disabled: !text.trim() || over > 0,
        onClick: () => {
          controls.changeConfig({ reader: text });
          onDone();
        },
      }}
    >
      <Voice>Paste anything long. I cut it into pages and read them to you one at a time.</Voice>
      <div className="pg-field st-long">
        <textarea
          rows={9}
          aria-label="Text to read"
          placeholder="An article, a letter, a chapter…"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      {over > 0 && <Needs>{`That’s ${over} letters more than I can keep.`}</Needs>}
      {controls.latestReply && text !== controls.latestReply && (
        <button type="button" className="pg-link" onClick={() => setText(controls.latestReply)}>
          Use my last answer
        </button>
      )}
      <Note>It stays on this phone until you change it.</Note>
    </Sheet>
  );
}
