/** Handlers for the user's TV: the Android TV over network ADB (remote keys, looking and
 *  acting by sight) and/or a Google Cast device (remote/cast.ts). */

import type { ToolResult } from "../../types";
import { chatOverLadder } from "../../ask";
import { mediaNow } from "../../platform";
import { approveDeviceAct } from "../../remote/deviceApproval";
import {
  castPlan,
  chooseRoute,
  meansThis,
  nativeCast,
  resolveThis,
  runCastControl,
  type CastEnv,
  type CastTv,
} from "../../remote/cast";
import {
  findYoutubeVideo,
  linkUrl,
  parseLink,
  runTvControl,
  tvEnv,
  type TvShell,
} from "../../remote/tv";
import { lookAtTv, runTvTask, type Sight } from "../../remote/tvSight";
import { type DispatchDeps, type Handler, httpCtxOf } from "./shared";

export const tvControl: Handler = (spec, deps) => {
  const action = String(spec.do ?? "");
  const target = String(spec.target ?? "");
  const what = String(spec.what ?? "");
  const castTv = deps.castTv ?? null;
  const route = chooseRoute(
    !!deps.tv,
    castTv?.name || (castTv ? "Cast" : ""),
    String(spec.device ?? ""),
  );
  if (route === "none" || (!deps.tv && !castTv)) {
    return { ok: false, summary: "No TV is set up yet — add it under Remote PC & TV, sir." };
  }
  if (route === "cast" && castTv)
    return runCastControl(castTv, action, target, what, castEnv(deps));
  const tv = deps.tv!;
  if (action === "look" || action === "task") return tvBySight(deps, tv, action, target);
  if (action === "cast") return castOverAdb(deps, tv, castTv, target, what);
  return runTvControl(tv, action, target, String(spec.app ?? "netflix"), adbEnv(deps), {
    season: Number(spec.season) || 0,
    episode: Number(spec.episode) || 0,
  });
};

function adbEnv(deps: DispatchDeps) {
  return tvEnv(httpCtxOf(deps), {
    phoneMedia: mediaNow,
    pausePhone: async () =>
      Boolean((await deps.platform.direct?.device({ action: "media_pause" }))?.ok),
  });
}

/** The Cast device's effects, with the device approval bound to this turn's deps. */
function castEnv(deps: DispatchDeps): CastEnv {
  return {
    ...nativeCast,
    phoneMedia: mediaNow,
    findYoutube: (title, channel) => findYoutubeVideo(title, channel, httpCtxOf(deps)),
    approve: (a) => approveDeviceAct(deps, { target: "tv", act: "cast", ...a }),
  };
}

/**
 * `cast` on the ADB TV: a named YouTube/Netflix link, else "this" (screen → share → made),
 * else what's playing on the phone — after the device approval. A "this" only the Cast
 * device can play (a video file, a song, a picture) goes there when one is set up.
 */
async function castOverAdb(
  deps: DispatchDeps,
  tv: TvShell,
  castTv: CastTv | null,
  target: string,
  what: string,
): Promise<ToolResult> {
  const name = tv.label?.trim() || "the TV";
  let link = target.trim() && !meansThis(target, what) ? parseLink(target) : null;
  let title = link ? "that link" : "";
  if (target.trim() && !meansThis(target, what) && !link) {
    // A video, song or picture link the ADB TV can't open: the Cast device can.
    if (castTv && castPlan(target, "").ok) {
      return runCastControl(castTv, "cast", target, "", castEnv(deps));
    }
    return { ok: false, summary: "That isn't a YouTube or Netflix link I can play on the TV." };
  }
  let phone = "";
  if (!link) {
    const pick = resolveThis("adb");
    if (!pick.found) {
      // Nothing on screen, shared or made: what's playing on the phone, as before. Read
      // first so nothing is asked about when there's nothing to send.
      const now = await mediaNow();
      if (!now.ok) {
        return {
          ok: false,
          summary: pick.summary || now.summary || "Nothing is playing on the phone.",
        };
      }
      phone = (now.title ?? "").trim();
    } else {
      link = parseLink(pick.url);
      if (!link) {
        if (castTv && castPlan(pick.url, pick.hint).ok) {
          return runCastControl(castTv, "cast", "", "this", castEnv(deps));
        }
        return {
          ok: false,
          summary: `${pick.title[0]?.toUpperCase() ?? ""}${pick.title.slice(1)} isn't a YouTube or Netflix link, and that's all ${name} can play from a link.`,
        };
      }
      title = pick.title;
    }
  }
  const body = link
    ? title && title !== "that link"
      ? `${title}\n${linkUrl(link)}`
      : linkUrl(link)
    : phone
      ? `“${phone}”, playing on this phone`
      : "What's playing on this phone";
  const yes = await approveDeviceAct(deps, {
    target: "tv",
    act: "cast",
    title: `Put this on ${name}?`,
    body,
    reason: `show ${link ? title || "that link" : "what's playing on this phone"} on ${name}`,
    targetLabel: name,
  });
  if (!yes.ok) return yes.result;
  return runTvControl(tv, "cast", link ? linkUrl(link) : "", "netflix", adbEnv(deps));
}

/** tv_control look / task (remote/tvSight.ts): the vision call goes over the route
 *  ladder with the screenshot attached, which keeps it to models that can see it. A
 *  task shows in the activity feed like a phone task, and STOP ends it. */
async function tvBySight(
  deps: DispatchDeps,
  tv: TvShell,
  action: string,
  target: string,
): Promise<ToolResult> {
  const sight: Sight = {
    see: async (system, prompt, image) => {
      try {
        const r = await chatOverLadder(
          [
            { role: "system", content: system },
            { role: "user", content: prompt, ...(image ? { images: [image] } : {}) },
          ],
          [],
          deps.config,
          deps.onFallback,
          { disableThinking: true, signal: deps.signal },
        );
        return r.text ?? "";
      } catch {
        return "";
      }
    },
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    shouldStop: () => deps.shouldStopPhoneTask?.() === true,
  };
  if (action === "look") return lookAtTv(tv, target, sight);
  const id = `tv_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  deps.onAgentEvent?.({ event: "agent_task", data: { id, kind: "tv", goal: target } });
  sight.onStep = (line, ok, kind) =>
    deps.onAgentEvent?.({ event: "agent_step", data: { id, line, ok, kind } });
  sight.onShot = (image) =>
    deps.onAgentEvent?.({
      event: "agent_shot",
      data: { id, image: `data:image/jpeg;base64,${image}` },
    });
  const result = await runTvTask(tv, target, sight);
  deps.onAgentEvent?.({
    event: "agent_task_end",
    data: { id, ok: result.ok, summary: result.summary, stopped: result.error === "cancelled" },
  });
  return result;
}
