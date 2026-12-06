// SmartHome.jsx — the phone's smart-home page (Settings ▸ Smart home).
//
// Two jobs: keep the list of devices JARVIS may control on this Wi-Fi, and find the ones
// that are already answering. A found device only fills the form: nothing is added or
// switched until the user presses Add, and every row has its own Test.

import { useState } from "react";
import { ConfirmButton } from "./controls";
import { Field, Group, More, Warn } from "./Sheet";
import Icon from "./Icon";
import { controlSmartHome } from "../brain/smartHome/controller";
import { parseSubnet, scanLan } from "../brain/smartHome/discovery";
import { addDevice, loadDevices, removeDevice } from "../brain/smartHome/store";
import { KIND_LABELS, PROTOCOL_KINDS, PROTOCOL_LABELS } from "../brain/smartHome/types";

const KINDS = ["light", "plug", "switch", "vacuum"];
const PROTOCOLS = ["shelly", "tasmota", "esphome", "hue", "home_assistant"];

const blank = {
  name: "",
  room: "",
  kind: "light",
  protocol: "shelly",
  address: "",
  token: "",
  entity: "",
  channel: 0,
};

function stateLine(device) {
  const last = device.last;
  if (!last?.at) return "Not checked yet";
  if (last.state) return last.state;
  if (last.on === true) return "On";
  if (last.on === false) return "Off";
  return "Answered";
}

export default function SmartHome() {
  const [devices, setDevices] = useState(() => loadDevices());
  const [form, setForm] = useState(blank);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [subnet, setSubnet] = useState("192.168.1");
  const [found, setFound] = useState(null);

  const set = (key) => (e) => {
    const value = e.target.value;
    setForm((current) => {
      const next = { ...current, [key]: value };
      // The system can't drive every kind: pick the first one it can.
      if (key === "protocol" && !PROTOCOL_KINDS[value].includes(next.kind)) {
        next.kind = PROTOCOL_KINDS[value][0];
      }
      return next;
    });
  };

  const submit = (e) => {
    e.preventDefault();
    try {
      addDevice({ ...form, channel: Number(form.channel) || 0 });
      setDevices(loadDevices());
      setMessage(`${form.name.trim()} added.`);
      setForm(blank);
    } catch (error) {
      setMessage(error?.message || "That device couldn't be added.");
    }
  };

  const test = async (device) => {
    setBusy(device.id);
    setMessage("");
    try {
      const result = await controlSmartHome({ action: "status", device: device.name });
      setMessage(result.summary);
      setDevices(loadDevices());
    } finally {
      setBusy("");
    }
  };

  const scan = async () => {
    if (!parseSubnet(subnet)) {
      setMessage("Enter the first three parts of your Wi-Fi address, e.g. 192.168.1.");
      return;
    }
    setBusy("scan");
    setFound(null);
    setMessage("");
    try {
      const results = await scanLan(subnet);
      setFound(results);
      setMessage(
        results.length
          ? `Found ${results.length} device${results.length === 1 ? "" : "s"}. Pick one to fill the form.`
          : "Nothing answered on that subnet. Check the first three numbers in Android's Wi-Fi settings.",
      );
    } catch (error) {
      setMessage(error?.message || "The scan couldn't run.");
    } finally {
      setBusy("");
    }
  };

  const pickFound = (device) => {
    setForm({
      ...blank,
      name: device.name,
      protocol: device.protocol,
      kind: device.kind,
      address: device.address,
    });
    setMessage(`${device.name} selected — finish the form below, then Add.`);
  };

  const needsToken = form.protocol === "hue" || form.protocol === "home_assistant";
  const needsEntity = ["esphome", "hue", "home_assistant"].includes(form.protocol);
  const needsChannel = form.protocol === "shelly" || form.protocol === "tasmota";

  return (
    <>
      <Group title="Devices">
        {devices.length === 0 ? (
          <div className="sp-field">
            <div className="sp-desc">
              No smart devices yet. Add a lamp, plug or the robot vacuum below — JARVIS then
              switches it by voice, e.g. “turn on the kitchen lamp”.
            </div>
          </div>
        ) : (
          devices.map((device) => (
            <div className="sp-field" key={device.id}>
              <div className="sp-status">
                <span className={`sp-lamp${device.last?.at ? " sp-lamp--on" : ""}`}>
                  {stateLine(device)}
                </span>
                <span className="sp-label">
                  {device.name}
                  {device.room ? ` · ${device.room}` : ""}
                </span>
                <button
                  type="button"
                  className="sp-btn sp-btn--quiet"
                  onClick={() => void test(device)}
                  disabled={busy === device.id}
                >
                  {busy === device.id ? "Checking…" : "Test"}
                </button>
                <ConfirmButton
                  confirmLabel="Remove?"
                  title={`Remove ${device.name}`}
                  onConfirm={() => setDevices(removeDevice(device.id))}
                >
                  Remove
                </ConfirmButton>
              </div>
              <div className="sp-desc">
                {KIND_LABELS[device.kind]} · {PROTOCOL_LABELS[device.protocol]} ·{" "}
                <span className="sp-mono">{device.address.replace(/^https?:\/\//, "")}</span>
                {device.entity ? ` · ${device.entity}` : ""}
              </div>
            </div>
          ))
        )}
        {message && (
          <div className="sp-field" role="status">
            <div className="sp-desc">{message}</div>
          </div>
        )}
      </Group>

      <Group title="Add a device">
        <form onSubmit={submit}>
          <Field label="Name">
            <input
              className="sp-input"
              value={form.name}
              onChange={set("name")}
              placeholder="Kitchen lamp"
              aria-label="Device name"
            />
          </Field>
          <Field label="Room" hint="Used when you say “the kitchen light”.">
            <input
              className="sp-input"
              value={form.room}
              onChange={set("room")}
              placeholder="kitchen"
              aria-label="Room"
            />
          </Field>
          <Field label="System">
            <select className="sp-input" value={form.protocol} onChange={set("protocol")}>
              {PROTOCOLS.map((protocol) => (
                <option key={protocol} value={protocol}>
                  {PROTOCOL_LABELS[protocol]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="What it is">
            <select className="sp-input" value={form.kind} onChange={set("kind")}>
              {KINDS.filter((kind) => PROTOCOL_KINDS[form.protocol].includes(kind)).map((kind) => (
                <option key={kind} value={kind}>
                  {KIND_LABELS[kind]}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Address"
            hint="The device's IP or local name. Leave the scheme off — http is assumed."
          >
            <input
              className="sp-input sp-mono"
              value={form.address}
              onChange={set("address")}
              placeholder="192.168.1.42"
              spellCheck={false}
              aria-label="Address"
            />
          </Field>
          {needsChannel && (
            <Field label="Relay" hint="0 is the first relay on the device.">
              <input
                className="sp-input"
                type="number"
                min={0}
                max={7}
                value={form.channel}
                onChange={set("channel")}
                aria-label="Relay number"
              />
            </Field>
          )}
          {needsEntity && (
            <Field
              label={form.protocol === "hue" ? "Light number" : "Entity / switch name"}
              hint={
                form.protocol === "home_assistant"
                  ? "Exactly as Home Assistant shows it, e.g. light.kitchen or vacuum.roborock."
                  : form.protocol === "hue"
                    ? "The light's number in the Hue app's API, e.g. 3."
                    : "The ESPHome switch's name, e.g. relay."
              }
            >
              <input
                className="sp-input sp-mono"
                value={form.entity}
                onChange={set("entity")}
                placeholder={form.protocol === "home_assistant" ? "light.kitchen" : "3"}
                spellCheck={false}
                aria-label="Entity"
              />
            </Field>
          )}
          {needsToken && (
            <Field
              label={form.protocol === "hue" ? "Bridge user key" : "Access token"}
              hint={
                form.protocol === "hue"
                  ? "The Hue API username for this bridge."
                  : "Home Assistant ▸ profile ▸ Long-lived access tokens."
              }
            >
              <input
                className="sp-input sp-mono"
                type="password"
                value={form.token}
                onChange={set("token")}
                autoComplete="off"
                spellCheck={false}
                aria-label="Token"
              />
            </Field>
          )}
          {form.protocol === "hue" && (
            <Warn>
              Hue is reached through its bridge. Press the bridge's button, then create a user key
              with the Hue API — the key goes above.
            </Warn>
          )}
          <div className="field-row">
            <button type="submit" className="btn btn--primary">
              Add device
            </button>
          </div>
        </form>
      </Group>

      <Group title="Find devices on this Wi-Fi">
        <Field
          label="Wi-Fi subnet"
          hint="The first three numbers of the phone's Wi-Fi address (Android ▸ Wi-Fi ▸ your network ▸ IP address)."
        >
          <div className="field-row">
            <input
              className="field field--mono"
              value={subnet}
              onChange={(e) => setSubnet(e.target.value)}
              placeholder="192.168.1"
              spellCheck={false}
              aria-label="Wi-Fi subnet"
            />
            <button
              type="button"
              className="btn"
              onClick={() => void scan()}
              disabled={busy === "scan"}
            >
              {busy === "scan" ? "Scanning…" : "Scan"}
            </button>
          </div>
        </Field>
        {busy === "scan" && (
          <div className="sp-desc">
            Looking at 254 addresses, two per device. This takes a few seconds.
          </div>
        )}
        {found?.map((device) => (
          <div className="sp-field sp-row" key={`${device.protocol}-${device.address}`}>
            <span className="sp-label">
              <Icon name="wifi" size={15} /> {device.name}
            </span>
            <span className="sp-value">
              {PROTOCOL_LABELS[device.protocol]} · {device.address.replace(/^https?:\/\//, "")}
            </span>
            <button
              type="button"
              className="sp-btn sp-btn--quiet"
              onClick={() => pickFound(device)}
            >
              Use
            </button>
          </div>
        ))}
        <More>
          A scan only reads each address's home page; it changes nothing. Shelly, Tasmota, ESPHome,
          Philips Hue and Home Assistant answer it. Robot vacuums (Roborock, Dreame, iRobot) keep
          their protocol encrypted, so they are controlled through Home Assistant instead.
        </More>
      </Group>
    </>
  );
}
