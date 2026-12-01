/* ── Live HUD panels (battery / network / weather) ────────────────────────────
 * Real device signals so the Power, Network and Weather panels aren't dead zeros:
 * device telemetry, whether the accessibility service is on, and where the phone
 * is — the pinned place (Settings) or device/IP location, which the Network and
 * Weather panels follow. */

import { useCallback, useEffect, useRef, useState } from "react";
import { androidPlatform } from "../../brain/platform";
import { LocationService } from "../../brain/tools/location";
import { subscribeTelemetry } from "../../brain/platform/deviceTelemetry";
import {
  fetchPanelWeather,
  netInfoFrom,
  resolveAmbientLocation,
} from "../../brain/platform/ambient";
import { saveStored } from "./storage";

export function useDevicePanels({ stored, setStored, pushWarning }) {
  const [telemetry, setTelemetry] = useState(null); // battery / network / RAM
  const [netInfo, setNetInfo] = useState(null); // public IP + city
  const [weather, setWeather] = useState(null); // current + hourly
  const locationRef = useRef(new LocationService(stored.pinnedLocation || ""));

  useEffect(() => subscribeTelemetry(setTelemetry), []);

  // Is the accessibility service on (the operator's hands)? Read on launch and each
  // time JARVIS comes back to the front — turning it on happens in Android Settings.
  const [appControlOn, setAppControlOn] = useState(null);
  useEffect(() => {
    const read = () => {
      if (document.visibilityState === "visible") {
        void androidPlatform.phone.isEnabled().then(setAppControlOn);
      }
    };
    read();
    document.addEventListener("visibilitychange", read);
    return () => document.removeEventListener("visibilitychange", read);
  }, []);
  // The home's weather comes from the same place as "what's the weather": a pinned place
  // first, then IP. The public IP alone placed it in whatever city the carrier's IP
  // geolocates to, ignoring the pin.
  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      const [ip, here] = await Promise.all([
        resolveAmbientLocation(),
        locationRef.current.coords().catch(() => null),
      ]);
      if (cancelled) return;
      if (ip) setNetInfo(netInfoFrom(ip));
      // The service caches its first fix until a pin changes: without a pin, a fresh IP
      // lookup each refresh follows the phone when it travels.
      const loc = locationRef.current.pinnedPlace ? (here ?? ip) : (ip ?? here);
      if (!loc) return;
      const w = await fetchPanelWeather(loc).catch(() => null);
      if (!cancelled && w) setWeather(w);
    };
    void tick();
    const iv = setInterval(tick, 15 * 60 * 1000); // refresh quarter-hourly
    return () => {
      cancelled = true;
      clearInterval(iv);
    };
  }, [stored.pinnedLocation]);

  const sendLocation = useCallback((lat, lon) => {
    locationRef.current.setDeviceCoords(lat, lon);
  }, []);

  const sendManualLocation = useCallback(
    (loc) => {
      if (loc?.clear) {
        setStored((prev) => {
          const next = { ...prev, pinnedLocation: "" };
          saveStored(next);
          return next;
        });
        locationRef.current.clearPinned();
        pushWarning("Location pin cleared — I'll auto-detect again.");
        return;
      }
      const place = (loc?.place ?? loc?.label ?? "").trim();
      if (!place) {
        setStored((prev) => {
          const next = { ...prev, pinnedLocation: "" };
          saveStored(next);
          return next;
        });
        locationRef.current.clearPinned();
        pushWarning("Location pin cleared — I'll auto-detect again.");
        return;
      }
      setStored((prev) => {
        const next = { ...prev, pinnedLocation: place };
        saveStored(next);
        return next;
      });
      locationRef.current.setPinned(place);
      pushWarning(`Pinned your location to ${place}.`);
    },
    [pushWarning, setStored],
  );

  return { telemetry, appControlOn, netInfo, weather, sendLocation, sendManualLocation };
}
