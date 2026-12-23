/* testCaseWords.js — what was taken out of a test case (brain/testCase.ts), in words. */
const KINDS = [
  ["names", "names"],
  ["numbers", "numbers"],
  ["links", "links"],
  ["words", "your words and JARVIS's"],
];

/** "names (2), links (1)": what was taken out, and in how many places. */
export function takenOut(removed) {
  return KINDS.filter(([key]) => removed[key] > 0)
    .map(([key, words]) => `${words} (${removed[key]})`)
    .join(", ");
}
