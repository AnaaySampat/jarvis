/* Guides.jsx — the text files the user wrote about how they like things done
   (brain/skillStore.ts). They shape answers; they can't run anything. A new one is off until
   it has been read. */
import { useRef, useState } from "react";
import { Note, Row, Value, Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import { artifactAction } from "../../brain/platform";
import {
  loadSkills,
  MAX_SKILL_CONTENT_CHARS,
  MAX_SKILL_FILE_CHARS,
  MAX_SKILLS,
  parseSkillFile,
  saveSkills,
} from "../../brain/skillStore";
import { Needs, Sure, Why } from "./parts";

const EXAMPLE = `---
name: Research Helper
description: Compare reliable sources
keywords: research, sources
---
Prefer primary sources. State uncertainty and cite your sources.`;

const about = (g) => g.description || g.sourceName;
const when = (g) =>
  g.keywords.length ? `When you mention ${g.keywords.join(" or ")}.` : "For every request.";

export default function GuidesPage({ open, onClose }) {
  const [guides, setGuides] = useState(loadSkills);
  const [reading, setReading] = useState("");
  const [problem, setProblem] = useState("");
  const [removing, setRemoving] = useState(false);
  const file = useRef(null);
  const guide = guides.find((g) => g.id === reading);

  const keep = (next) => {
    try {
      saveSkills(next);
      setGuides(next);
      setProblem("");
      return true;
    } catch (error) {
      setProblem(error?.message || "That didn’t save. Try it again.");
      return false;
    }
  };
  const take = async (event) => {
    const picked = event.target.files?.[0];
    event.target.value = "";
    if (!picked) return;
    try {
      if (picked.size > MAX_SKILL_FILE_CHARS * 4) throw new Error("That file is too large.");
      const found = parseSkillFile(picked.name, await picked.text());
      const now = loadSkills();
      if (now.length >= MAX_SKILLS)
        throw new Error(`You have ${MAX_SKILLS} guides, and that’s all I can keep.`);
      if (keep([...now, found])) setReading(found.id);
    } catch (error) {
      setProblem(error?.message || "I couldn’t read that file.");
    }
  };
  const turn = (id, enabled) =>
    keep(loadSkills().map((g) => (g.id === id ? { ...g, enabled } : g)));

  return (
    <Sheet
      open={open}
      title="Guides I follow"
      onClose={onClose}
      action={{ label: "Import a guide", onClick: () => file.current?.click() }}
      actions={
        <Why title="What a guide is">
          <p>
            A guide is a text file that tells me how you like something done. It can’t run anything
            by itself, and it gives me no new permissions.
          </p>
          <p>
            It can be Markdown, plain text or JSON. Keywords keep it to the requests that mention
            them. I follow up to three guides at once, and keep up to {MAX_SKILLS}, each up to{" "}
            {MAX_SKILL_CONTENT_CHARS.toLocaleString()} letters.
          </p>
        </Why>
      }
    >
      <input
        ref={file}
        type="file"
        hidden
        aria-label="Choose the file"
        accept=".md,.markdown,.txt,.json,text/markdown,text/plain,application/json"
        onChange={(e) => void take(e)}
      />
      <Needs>{problem}</Needs>
      {!guides.length && (
        <Voice>
          None yet. Write down how you like something done, a report or an email or a workout log,
          and I’ll follow it.
        </Voice>
      )}
      {guides.map((g) => (
        <Row
          key={g.id}
          title={g.name}
          sub={g.enabled ? about(g) : `Off. ${about(g)}`}
          onClick={() => setReading(g.id)}
        />
      ))}
      <button
        type="button"
        className="pg-link"
        onClick={() => void artifactAction("share", "jarvis-guide.md", EXAMPLE)}
      >
        Share an example to start from
      </button>

      <Sheet
        open={Boolean(guide)}
        title={guide?.name ?? ""}
        onClose={() => setReading("")}
        action={
          guide && {
            label: guide.enabled ? "Stop following it" : "Follow it",
            onClick: () => turn(guide.id, !guide.enabled),
          }
        }
        actions={
          <button type="button" className="pg-tool" onClick={() => setRemoving(true)}>
            Remove
          </button>
        }
      >
        {guide && (
          <>
            <Voice>
              {guide.enabled
                ? "I follow this one."
                : "I don’t follow this one yet. Read it first: it changes how I answer."}
            </Voice>
            <Value name="From" value={guide.sourceName} />
            <Note>{when(guide)}</Note>
            <pre className="st-guide">{guide.content}</pre>
          </>
        )}
      </Sheet>
      <Sure
        open={removing && Boolean(guide)}
        title={`Remove “${guide?.name}”?`}
        go="Remove it"
        onGo={() => {
          if (keep(loadSkills().filter((g) => g.id !== guide.id))) setReading("");
        }}
        onClose={() => setRemoving(false)}
      >
        I stop following it, and my copy goes. The file you imported stays where it is.
      </Sure>
    </Sheet>
  );
}
