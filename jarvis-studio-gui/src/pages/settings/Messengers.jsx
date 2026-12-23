/* Messengers.jsx — answering on WhatsApp (WhatsAppInbox.kt: through its notifications) and on
   Telegram (TelegramBot.kt: the user's own bot). Each is a page of its own, opened from
   Devices and from Settings; every change is saved at once. */
import { useState } from "react";
import { Card, Head, Note, Switch, Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import { requestNotificationAccess } from "../../brain/platform";
import { Needs, People, Pick, Sure, Why } from "./parts";
import { useSave } from "./saving";

/** What someone may do from there, on both. */
const REACH =
  "From there I can set alarms, timers and reminders, flip this phone’s switches, play music and look things up. I never message anyone else or read your phone to them.";

const list = (raw) => [
  ...new Set(
    String(raw || "")
      .split(/[,;\n]/)
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];

/** Answering by the phone itself while JARVIS is closed (BackgroundTurn.kt): one switch for
 *  both, so each page says so. */
function WhenClosed({ on, other, onChange }) {
  return (
    <>
      <Switch
        title="Answer when the app is closed"
        sub={`For ${other} too`}
        on={on}
        onChange={onChange}
      />
      <Note>
        With the app closed I only do simple things: the phone’s switches, the volume, a timer, an
        alarm or a reminder, and the time, the date or the weather. The rest waits until you open
        me. It uses your model keys, like a chat.
      </Note>
    </>
  );
}

const WA_WHEN = [
  { value: "always", title: "Always" },
  {
    value: "pc_off",
    title: "When my PC is off",
    sub: "While it’s connected, the PC answers instead. Its own WhatsApp must be on.",
  },
];

export function WhatsAppPage({ open, onClose, sysInfo, onSave }) {
  const [save, problem] = useSave(onSave);
  const mode = sysInfo.wa_mode || "off";
  const on = mode !== "off";
  const people = list(sysInfo.wa_allowed);
  return (
    <Sheet
      open={open}
      title="WhatsApp"
      onClose={onClose}
      actions={
        <Why title="Talking to me from WhatsApp">
          <p>
            WhatsApp never notifies you about your own messages, so your “Message yourself” chat
            can’t reach me on this phone. It can on a PC with WhatsApp linked.
          </p>
          <p>
            To chat with me here, give me a number of my own: WhatsApp Business with a second number
            works. Then allow your main number.
          </p>
          <p>
            I answer while Android lets me run. After a while in the background you get a “tap to
            run” notification instead, and opening me answers it.
          </p>
        </Why>
      }
    >
      <Switch
        title="Answer on WhatsApp"
        sub="Messages that start with “Jarvis”, from people you allow"
        on={on}
        onChange={(next) => void save({ wa_mode: next ? "always" : "off" })}
      />
      <Needs>{problem}</Needs>
      {on && sysInfo.wa_access === false && (
        <Card
          title="I can’t see WhatsApp’s messages"
          sub="Turn on notification access for JARVIS"
          onClick={() => void requestNotificationAccess()}
        />
      )}
      {on && (
        <>
          <Pick
            name="When"
            ask="When should I answer?"
            options={WA_WHEN}
            value={mode}
            onPick={(wa_mode) => void save({ wa_mode })}
          />
          <Head>Who may command me</Head>
          {!people.length && <Needs>Nobody yet, so I answer no one.</Needs>}
          <People
            names={people}
            add="Allow someone"
            addTitle="Who may command me?"
            addNote="Their name exactly as it is in your contacts, or their number."
            label="Name or number"
            placeholder="+44 7700 900123"
            off="I’ll ignore their messages, as I do everyone else’s."
            onChange={(names) => void save({ wa_allowed: names.join(", ") })}
          />
          <Note>Groups and everyone else are ignored. {REACH}</Note>
          <Head>With the app closed</Head>
          <WhenClosed
            on={sysInfo.bg_answer === true}
            other="Telegram"
            onChange={(bg_answer) => void save({ bg_answer })}
          />
        </>
      )}
    </Sheet>
  );
}

/** What the bot's listener last said (TelegramBot.kt). */
const BOT = {
  ok: (s) => ({
    says: s.telegram_bot ? `I’m reading @${s.telegram_bot}.` : "I’m reading your bot.",
  }),
  unauthorized: () => ({
    bad: "Telegram refused this token. Ask BotFather for a new one with /token.",
  }),
  conflict: () => ({
    bad: "Another program is reading this bot’s messages. Stop it, or give me a bot of my own.",
  }),
  offline: () => ({ bad: "I can’t reach Telegram right now. I’ll keep trying." }),
};

export function TelegramPage({ open, onClose, sysInfo, onSave }) {
  const [save, problem] = useSave(onSave);
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const on = sysInfo.telegram_on === true;
  const has = sysInfo.has_telegram_token === true;
  const ids = String(sysInfo.telegram_allowed || "")
    .split(/[^0-9]+/)
    .filter(Boolean);
  const asked = (sysInfo.telegram_strangers || []).filter((s) => !ids.includes(String(s.id)));
  const { says = has ? "Asking Telegram about your bot…" : "", bad } =
    (on && has && BOT[sysInfo.telegram_state]?.(sysInfo)) || {};
  const allow = (next) => void save({ telegram_allowed: next.join(", ") });
  const typed = token.trim();

  const keep = async () => {
    setSaving(true);
    // The bot is read only while this is on, and that is what tests the token.
    if (await save({ telegram_bot_token: typed, telegram_on: true })) setToken("");
    setSaving(false);
  };

  return (
    <Sheet
      open={open}
      title="Telegram"
      onClose={onClose}
      action={
        typed
          ? {
              label: saving ? "Saving…" : "Save and test",
              go: true,
              disabled: saving,
              onClick: () => void keep(),
            }
          : undefined
      }
      actions={
        <>
          {has && (
            <button type="button" className="pg-tool" onClick={() => setRemoving(true)}>
              Remove
            </button>
          )}
          <Why title="Talking to me from Telegram">
            <p>
              This phone reads your bot over a secure connection to Telegram. No server of ours sits
              in between.
            </p>
            <p>
              I answer while Android lets me run. After a while in the background you get a “tap to
              run” notification instead, and opening me answers it. With “Hey Jarvis” on I keep
              running and notice messages at once, otherwise I look at least every 15 minutes.
            </p>
            <p>
              A message older than 15 minutes when I see it isn’t run, and I tell whoever sent it.
            </p>
          </Why>
        </>
      }
    >
      {!has && (
        <Voice>
          In Telegram, message BotFather, send <b>/newbot</b>, and paste the token it gives you
          here.
        </Voice>
      )}
      {has && (
        <Switch
          title="Answer my Telegram bot"
          sub={on ? (bad ? undefined : says) : "Off. I don’t look at its messages."}
          on={on}
          onChange={(telegram_on) => void save({ telegram_on })}
        />
      )}
      <Needs>{problem || bad}</Needs>
      {on &&
        asked.map((s) => (
          <Card key={s.id} title={`${s.name} wants to use me`} sub={`Telegram number ${s.id}`}>
            <button
              type="button"
              className="pg-link"
              aria-label={`Allow ${s.name}`}
              onClick={() => allow([...ids, String(s.id)])}
            >
              Allow
            </button>
          </Card>
        ))}
      {on && has && (
        <>
          <Head>Who may command me</Head>
          {!ids.length && (
            <Needs>
              Nobody yet. Write to your bot from your own Telegram, and you can allow yourself here.
            </Needs>
          )}
          <People
            names={ids}
            sub="Telegram number"
            add="Allow by number"
            addTitle="Whose Telegram?"
            addNote="Their Telegram user number, not their phone number. It’s easier to write to the bot: whoever does shows up here."
            label="Telegram user number"
            placeholder="123456789"
            inputMode="numeric"
            off="I’ll ignore their messages, as I do everyone else’s."
            onChange={allow}
          />
          <Note>Allow only accounts you know. Groups and everyone else are ignored. {REACH}</Note>
          <Head>With the app closed</Head>
          <WhenClosed
            on={sysInfo.bg_answer === true}
            other="WhatsApp"
            onChange={(bg_answer) => void save({ bg_answer })}
          />
          <Head>Another bot</Head>
        </>
      )}
      <label className="pg-label" htmlFor="st-bot">
        Bot token
      </label>
      <div className="pg-field">
        <input
          id="st-bot"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={token}
          placeholder={has ? "Saved. Paste a new one to replace it" : "123456789:AA…"}
          onChange={(e) => setToken(e.target.value)}
        />
      </div>
      <div className="st-notes">
        <Note>It’s kept in Android’s secure storage.</Note>
      </div>
      <Sure
        open={removing}
        title="Remove your bot?"
        go="Remove it"
        onGo={() => void save({ telegram_bot_token: "" })}
        onClose={() => setRemoving(false)}
      >
        I forget its token and stop answering on Telegram. Who you allowed is kept.
      </Sure>
    </Sheet>
  );
}
