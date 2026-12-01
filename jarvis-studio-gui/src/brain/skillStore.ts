/** User-imported guidance is local text, never executable code or a tool definition.
 *  Parsing, validation and prompt building are Rust: core/src/memory/skills.rs. */
import { coreCall } from "./core";

export const SKILL_STORAGE_KEY = "jarvis.user-skills.v1";
export const MAX_SKILL_FILE_CHARS = 100_000;
export const MAX_SKILL_CONTENT_CHARS = 12_000;
export const MAX_SKILLS = 50;
export const MAX_ACTIVE_SKILLS = 3;
export const MAX_ACTIVE_SKILL_CHARS = 18_000;

export type UserSkill = {
  id: string;
  name: string;
  description: string;
  content: string;
  keywords: string[];
  enabled: boolean;
  createdAt: number;
  sourceName: string;
};
export type SkillStorage = Pick<Storage, "getItem" | "setItem">;

/** What the core makes of a skill file; the id's time and random suffix are added here. */
type ParsedSkill = Pick<
  UserSkill,
  "name" | "description" | "content" | "keywords" | "sourceName"
> & { slug: string };

/** Parse an uploaded `.md`, `.markdown`, `.txt` (optional frontmatter) or `.json` skill
 *  file into a disabled skill; throws a readable message for a bad file. */
export function parseSkillFile(fileName: string, rawContent: string, now = Date.now()): UserSkill {
  const parsed = coreCall<{ ok: ParsedSkill } | { err: string }>(
    "memory.parse_skill_file",
    fileName,
    typeof rawContent === "string" ? rawContent : "",
  );
  if ("err" in parsed) throw new Error(parsed.err);
  const { slug, name, description, content, keywords, sourceName } = parsed.ok;
  return {
    id: `${slug}-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    description,
    content,
    keywords,
    enabled: false,
    createdAt: now,
    sourceName,
  };
}

/** Which stored entries are well-formed skills (one call for the lot). */
function validSkills(items: unknown[]): boolean[] {
  return coreCall("memory.valid_skills", items);
}

export function loadSkills(storage?: SkillStorage): UserSkill[] {
  try {
    const target = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
    const raw = target?.getItem(SKILL_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const valid = validSkills(parsed);
    return (parsed as UserSkill[])
      .filter((_, index) => valid[index])
      .filter((skill) => {
        if (seen.has(skill.id)) return false;
        seen.add(skill.id);
        return true;
      })
      .slice(0, MAX_SKILLS);
  } catch {
    return [];
  }
}

export function saveSkills(skills: UserSkill[], storage?: SkillStorage): void {
  const target = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
  if (!target) throw new Error("Local skill storage is not available.");
  if (skills.length > MAX_SKILLS)
    throw new Error(`JARVIS supports up to ${MAX_SKILLS} saved skills.`);
  if (!validSkills(skills).every(Boolean))
    throw new Error("The skill library contains invalid entries.");
  target.setItem(SKILL_STORAGE_KEY, JSON.stringify(skills));
}

/** The prompt block for the enabled skills this request activates (at most three, their
 *  instructions capped at MAX_ACTIVE_SKILL_CHARS), or "" when none does. */
export function skillPromptFor(text: string, skills = loadSkills()): string {
  return coreCall("memory.skill_prompt_for", text, skills);
}
