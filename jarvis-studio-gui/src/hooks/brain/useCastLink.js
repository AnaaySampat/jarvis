/* ── The user's Google Cast device ──────────────────────────────────────────────
 * Settings ▸ Remote PC & TV ▸ "Find Cast devices": scan the home Wi-Fi (CastDiscovery.kt),
 * pick one, and it's remembered here. `castTv` is what the brain's `tv_control` drives
 * (remote/cast.ts), null when none is chosen. When the device moves to a new address,
 * tv_control finds it again by its id and the new address is saved. */

import { useCallback, useMemo, useState } from "react";
import { readJson, writeJson } from "../../brain/memory/store";
import { castDiscover } from "../../brain/platform/cast";
import { CAST_KEY, kv, sanitizeCastConfig } from "./storage";

export function useCastLink() {
  const [castConfig, setCastConfig] = useState(() =>
    sanitizeCastConfig(readJson(kv, CAST_KEY, null)),
  );
  const [castFound, setCastFound] = useState([]);
  const [castScanning, setCastScanning] = useState(false);

  const castTv = useMemo(() => {
    if (!castConfig) return null;
    return {
      ...castConfig,
      moved: (device) => {
        const cur = sanitizeCastConfig(readJson(kv, CAST_KEY, null));
        if (!cur || cur.id !== device.id) return;
        const next = sanitizeCastConfig({ ...cur, host: device.host, port: device.port });
        if (!next) return;
        writeJson(kv, CAST_KEY, next);
        setCastConfig(next);
      },
    };
  }, [castConfig]);

  // A scan says what it found; nothing is chosen until the user picks one.
  const findCast = useCallback(async () => {
    setCastScanning(true);
    try {
      const r = await castDiscover(5_000);
      const devices = r.devices.map(sanitizeCastConfig).filter(Boolean);
      setCastFound(devices);
      if (devices.length) {
        return {
          ok: true,
          summary: `Found ${devices.length} Cast device${devices.length === 1 ? "" : "s"}.`,
        };
      }
      return {
        ok: false,
        summary:
          r.summary ||
          "No Cast devices answered. Check the TV is on and on the same Wi-Fi as this phone.",
      };
    } finally {
      setCastScanning(false);
    }
  }, []);

  const pickCast = useCallback((device) => {
    const next = sanitizeCastConfig(device);
    if (!next) return { ok: false, summary: "That Cast device can't be used." };
    writeJson(kv, CAST_KEY, next);
    setCastConfig(next);
    return { ok: true, summary: `JARVIS will cast to ${next.name}.` };
  }, []);

  const forgetCast = useCallback(() => {
    kv.remove(CAST_KEY);
    setCastConfig(null);
  }, []);

  return { castConfig, castTv, castFound, castScanning, findCast, pickCast, forgetCast };
}
