import { afterEach, describe, expect, it, vi } from "vitest";
import { isAbort, isRetryable } from "../errorClass";
import { platformFetch, postJson, resilientFetch, withRetry } from "./httpClient";

/** A fetch that never answers on its own — it settles only when aborted. */
function hangingFetch() {
  return vi.fn(
    (_url: string, init?: RequestInit) =>
      new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
      ),
  );
}

describe("platformFetch timeout", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps the 30s default, but honours a longer per-call ceiling", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", hangingFetch());

    let defaultDone = false;
    let longDone = false;
    platformFetch()("https://x.test").catch(() => (defaultDone = true));
    platformFetch(90_000)("https://x.test").catch(() => (longDone = true));

    await vi.advanceTimersByTimeAsync(31_000);
    expect(defaultDone).toBe(true);
    // The operator's call must survive past the chat-turn default…
    expect(longDone).toBe(false);

    await vi.advanceTimersByTimeAsync(60_000);
    // …and still be cut off, so a dead route fails over.
    expect(longDone).toBe(true);
  });
});

/** A 200 whose body is `chunks` as they are asked for, then silence (or the end). It never
 *  looks at the request's signal, so only the client's own deadline can end it. */
function streamed(chunks: string[], cancel: () => void, ends = false) {
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        const next = chunks.shift();
        if (next !== undefined) controller.enqueue(new TextEncoder().encode(next));
        else if (ends) controller.close();
        else return new Promise<void>(() => {}); // the server has stopped sending
      },
      cancel,
    }),
    { status: 200, headers: { "x-ratelimit-remaining-requests": "7" } },
  );
}

describe("the deadline covers the body, not just the headers", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("gives up on a model reply that stalls halfway, as a failure the ladder routes around", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    vi.stubGlobal("fetch", async () => streamed(['{"choices":[{"mess'], cancel));
    let err: unknown;
    platformFetch()("https://api.groq.com/chat")
      .then((r) => r.json())
      .catch((e: unknown) => (err = e));
    await vi.advanceTimersByTimeAsync(29_000);
    expect(err).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(String(err)).toContain("Network request to api.groq.com failed: timed out after 30s");
    expect(isRetryable(err)).toBe(true);
    expect(isAbort(err)).toBe(false);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("retries a request whose body stalled (speech, the Vertex token)", async () => {
    vi.useFakeTimers();
    const fetched = vi
      .fn()
      .mockImplementationOnce(async () => streamed(['{"te'], () => {}))
      .mockImplementationOnce(async () => streamed(['{"text":', '"hi"}'], () => {}, true));
    vi.stubGlobal("fetch", fetched);
    const heard = withRetry(() => platformFetch()("https://api.groq.com/stt")).then((r) =>
      r.json(),
    );
    await vi.advanceTimersByTimeAsync(32_000);
    expect(await heard).toEqual({ text: "hi" });
    expect(fetched).toHaveBeenCalledTimes(2);
  });

  it("stops reading when the caller cancels, and lets go of its signal once it's done", async () => {
    const cancel = vi.fn();
    vi.stubGlobal("fetch", async () => streamed(["half"], cancel));
    const stop = new AbortController();
    const asked = resilientFetch("https://x.test", { signal: stop.signal });
    const settled = expect(asked).rejects.toThrow("Network request to x.test failed");
    await new Promise((r) => setTimeout(r, 0));
    stop.abort();
    await settled;
    expect(cancel).toHaveBeenCalledTimes(1);

    let signal: AbortSignal | undefined;
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
      signal = init.signal!;
      return streamed(["whole"], () => {}, true);
    });
    const later = new AbortController();
    await resilientFetch("https://x.test", { signal: later.signal });
    later.abort();
    expect(signal!.aborted).toBe(false);
  });

  it("hands back the status, headers, address and every byte", async () => {
    const bytes = new TextEncoder().encode("Caffè in centro");
    const cut = bytes.indexOf(0xc3) + 1; // between the two bytes of the è
    vi.stubGlobal("fetch", async () => {
      const res = new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(bytes.slice(0, cut));
            controller.enqueue(bytes.slice(cut));
            controller.close();
          },
        }),
        { status: 429, headers: { "retry-after": "12" } },
      );
      Object.defineProperty(res, "url", { value: "https://x.test/final" });
      return res;
    });
    const r = await resilientFetch("https://x.test");
    expect([r.status, r.ok, r.headers.get("retry-after"), r.url]).toEqual([
      429,
      false,
      "12",
      "https://x.test/final",
    ]);
    expect(await r.text()).toBe("Caffè in centro");
  });

  it("passes on a response that has no body", async () => {
    const empty = new Response(null, { status: 204 });
    vi.stubGlobal("fetch", async () => empty);
    expect(await resilientFetch("https://x.test")).toBe(empty);
  });

  it("reads no further than maxBytes, and drops the rest", async () => {
    const cancel = vi.fn();
    vi.stubGlobal("fetch", async () => streamed(["12345", "67890", "abc"], cancel));
    const r = await resilientFetch("https://x.test", {}, 1_000, 8);
    expect(await r.text()).toBe("12345678");
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("says a dropped connection is a network failure", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          new ReadableStream({
            pull: (controller) => controller.error(new TypeError("network error")),
          }),
        ),
    );
    await expect(postJson("https://x.test", "{}")).rejects.toThrow(
      "Network request to x.test failed: network error",
    );
  });
});

describe("on the phone, through the real HTTP plugin", () => {
  /** The plugin's native side: the headers arrive, then `reads` answers each body read. */
  function nativeHttp(reads: () => Promise<ArrayBuffer>) {
    const calls: string[] = [];
    const invoke = async (cmd: string) => {
      calls.push(cmd.replace("plugin:http|", ""));
      if (cmd.endsWith("|fetch")) return 1;
      if (cmd.endsWith("|fetch_send"))
        return { status: 200, statusText: "OK", url: "https://x.test/", headers: [], rid: 2 };
      if (cmd.endsWith("|fetch_read_body")) return reads();
      return undefined;
    };
    vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke } });
    return calls;
  }
  /** A body chunk as the native side sends it: the bytes, then 0, or 1 alone at the end. */
  const chunk = (text: string) => new TextEncoder().encode(`${text}\0`).buffer as ArrayBuffer;
  const end = () => new Uint8Array([1]).buffer;

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("ends a stalled body at the deadline, drops it natively, and doesn't ask again", async () => {
    vi.useFakeTimers();
    const webview = vi.fn();
    vi.stubGlobal("fetch", webview);
    const parts = [Promise.resolve(chunk('{"cand')), new Promise<ArrayBuffer>(() => {})];
    const calls = nativeHttp(() => parts.shift()!);
    let err: unknown;
    resilientFetch("https://x.test", {}, 5_000).catch((e: unknown) => (err = e));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(String(err)).toContain("timed out after 5s");
    expect(calls).toContain("fetch_cancel_body");
    expect(webview).not.toHaveBeenCalled();
  });

  it("cancels nothing after a whole answer, even when the caller hangs up later", async () => {
    const parts = [chunk('{"a":'), chunk("1}"), end()];
    const calls = nativeHttp(async () => parts.shift()!);
    const turn = new AbortController();
    const r = await resilientFetch("https://x.test", { signal: turn.signal });
    expect(await r.json()).toEqual({ a: 1 });
    turn.abort();
    expect(calls.filter((c) => c.includes("cancel"))).toEqual([]);
  });
});

describe("the lab's address", () => {
  const url = "https://api.groq.com/openai/v1/models?limit=5";

  /** The client as a build with this flag has it, and every address it asks for. */
  async function client(lab: boolean | undefined, answer: () => Promise<Response>) {
    vi.resetModules();
    if (lab !== undefined) vi.stubGlobal("__JARVIS_LAB__", lab);
    const asked: string[] = [];
    vi.stubGlobal("fetch", (to: string) => {
      asked.push(to);
      return answer();
    });
    return { asked, fetch: (await import("./httpClient")).resilientFetch };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("is never used outside a lab build", async () => {
    for (const lab of [undefined, false]) {
      const real = await client(lab, async () => new Response("ok"));
      await real.fetch(url);
      await real.fetch("http://192.168.0.9:8931/mcp");
      expect(real.asked).toEqual([url, "http://192.168.0.9:8931/mcp"]);
      vi.unstubAllGlobals();
    }
  });

  it("takes https in a lab build, and leaves http alone", async () => {
    const lab = await client(true, async () => new Response("ok"));
    await lab.fetch(url);
    await lab.fetch("http://192.168.0.9:8931/mcp");
    expect(lab.asked).toEqual([
      "http://127.0.0.1:8787/api.groq.com/openai/v1/models?limit=5",
      "http://192.168.0.9:8931/mcp",
    ]);
  });

  it("still names the real host when a lab request fails", async () => {
    const lab = await client(true, async () => {
      throw new Error("error sending request for url (http://127.0.0.1:8787/api.groq.com/x)");
    });
    const err = await lab.fetch(url).catch((e: Error) => e.message);
    expect(err).toBe(
      "Network request to api.groq.com failed: error sending request for url (https://api.groq.com/x)",
    );
  });
});
