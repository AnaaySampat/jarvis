/* ── The user's TV (network ADB) ─────────────────────────────────────────────
 * The saved TV record and the shell the brain's `tv_control` drives (null when no
 * TV is set up, so `tv_control` isn't even advertised), plus pairing it. */

import { useCallback, useMemo, useState } from "react";
import { readJson, writeJson } from "../../brain/memory/store";
import { wolSend } from "../../brain/platform";
import { nativeTvShell } from "../../brain/remote/tv";
import { TV_KEY, kv, sanitizeTvConfig } from "./storage";
import { markHomeNetwork } from "./links";

export function useTvLink() {
  const [tvConfig, setTvConfig] = useState(() => sanitizeTvConfig(readJson(kv, TV_KEY, null)));
  // null when no TV is set up, so `tv_control` isn't even advertised.
  const tv = useMemo(() => {
    if (!tvConfig) return null;
    // The TV's MAC is read over ADB the first time it answers, so it can be woken
    // from off next time (Wake-on-LAN, remote/tv.ts wakeTv).
    const onMac = (mac) => {
      const cur = sanitizeTvConfig(readJson(kv, TV_KEY, null));
      if (!cur || cur.host !== tvConfig.host || cur.mac === mac) return;
      const next = { ...cur, mac };
      writeJson(kv, TV_KEY, next);
      setTvConfig(next);
    };
    const shell = nativeTvShell(tvConfig.host, undefined, {
      mac: tvConfig.mac,
      onMac,
      send: wolSend,
      onLan: markHomeNetwork,
    });
    // The name on the "Put this on <TV>?" approval card.
    shell.label = tvConfig.model || "";
    return shell;
  }, [tvConfig]);
  // Saved only once the TV actually answers, which on the first connection means the
  // user accepted "Allow USB debugging?" on the TV.
  const pairTV = useCallback(async (host) => {
    const clean = sanitizeTvConfig({ host });
    if (!clean) {
      return {
        ok: false,
        summary: "That isn't a TV address — use the IP in the TV's network settings.",
      };
    }
    let mac = "";
    const shell = nativeTvShell(clean.host, undefined, {
      onMac: (m) => (mac = m),
      onLan: markHomeNetwork,
    });
    const r = await shell("getprop ro.product.model");
    if (!r.ok || r.exitCode !== 0)
      return { ok: false, summary: r.summary || "The TV didn't answer." };
    const next = sanitizeTvConfig({ ...clean, model: r.output, mac });
    writeJson(kv, TV_KEY, next);
    setTvConfig(next);
    return { ok: true, summary: `Connected to ${next.model || "the TV"}.` };
  }, []);
  const unpairTV = useCallback(() => {
    kv.remove(TV_KEY);
    setTvConfig(null);
  }, []);

  return { tvConfig, tv, pairTV, unpairTV };
}
