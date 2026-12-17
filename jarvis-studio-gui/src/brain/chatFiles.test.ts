import { afterEach, describe, expect, it } from "vitest";
import {
  KEEP_MS,
  chatFile,
  forgetFiles,
  receivedFile,
  rememberChatFile,
  rememberReceived,
} from "./chatFiles";

afterEach(() => forgetFiles());

const T = 1_797_400_000_000;

describe("files on hand for the devices tool", () => {
  it("finds a chat file by name, by name without extension, or as “this” (the newest)", () => {
    rememberChatFile("old.pdf", new Blob(["a"]), T);
    rememberChatFile("Notes.txt", new Blob(["b"]), T + 1);
    expect(chatFile("notes.txt", T + 2)?.name).toBe("Notes.txt");
    expect(chatFile("old", T + 2)?.name).toBe("old.pdf");
    expect(chatFile("this", T + 2)?.name).toBe("Notes.txt");
    expect(chatFile("missing", T + 2)).toBeUndefined();
    expect(chatFile("", T + 2)).toBeUndefined();
  });

  it("forgets a file after 30 minutes", () => {
    rememberChatFile("a.pdf", new Blob(["a"]), T);
    rememberReceived(
      { name: "b.pdf", outboxPath: "/o/b.pdf", bytes: 1, mediaType: "application/pdf" },
      T,
    );
    expect(chatFile("a.pdf", T + KEEP_MS)).toBeUndefined();
    expect(receivedFile("b.pdf", T + KEEP_MS)).toBeUndefined();
  });

  it("keeps files from the PC apart from chat files", () => {
    rememberReceived(
      { name: "circular.pdf", outboxPath: "/o/c.pdf", bytes: 9, mediaType: "application/pdf" },
      T,
    );
    expect(receivedFile("circular", T + 1)).toMatchObject({ outboxPath: "/o/c.pdf" });
    expect(chatFile("circular", T + 1)).toBeUndefined();
  });
});
