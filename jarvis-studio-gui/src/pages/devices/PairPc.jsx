/* PairPc.jsx — pairing the user's PC: scan its code, then type the PIN beside it. */
import { lazy, Suspense, useState } from "react";
import { Voice } from "../../components/page";
import Sheet from "../../components/Sheet";
import { Needs, Why } from "../settings/parts";
import { readPairingCode } from "./pairing";

// jsQR is ~127 kB and pairing is done once: it loads when this page opens.
const QrScanner = lazy(() => import("../../components/QrScanner"));

/** `onPair(config)` keeps it (false if it couldn't); `onDone()` once it did. */
export default function PairPc({ onPair, onClose, onDone }) {
  const [pair, setPair] = useState(null); // read from the code, waiting for the PIN
  const [pin, setPin] = useState("");
  const [problem, setProblem] = useState("");
  const [looks, setLooks] = useState(0); // a code that was no good: the camera starts over
  const read = (text) => {
    const code = readPairingCode(text, Date.now());
    setProblem(code.problem ?? "");
    if (code.pair) setPair(code.pair);
    else setLooks((n) => n + 1);
  };
  const back = () => {
    setPair(null);
    setPin("");
    setProblem("");
  };
  const finish = () => {
    if (pin.length !== 6) return;
    if (onPair({ ...pair, pin }) === false)
      return setProblem("That didn’t save. Make a new code on the PC and scan it.");
    onDone();
  };
  const why = (
    <Why title="How pairing works">
      <p>
        The code says which PC it is and where to find it, and runs out after a couple of minutes.
        The PIN isn’t in it, so a photo of the code pairs nothing.
      </p>
      <p>
        With Tailscale on the PC and on this phone I can reach the PC from any network. Without it,
        both have to be on the same one.
      </p>
    </Why>
  );
  if (pair)
    return (
      <Sheet
        open
        title="Pair your PC"
        onClose={back}
        action={{ label: "Pair", go: true, disabled: pin.length !== 6, onClick: finish }}
        actions={why}
      >
        <Voice>Got it. Now type the 6 digits next to the code on your PC.</Voice>
        <div className="pg-field dv-pin">
          <input
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            aria-label="The PIN on your PC"
            placeholder="000000"
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
            onKeyDown={(e) => e.key === "Enter" && finish()}
          />
        </div>
        <Needs>{problem}</Needs>
      </Sheet>
    );
  return (
    <Sheet open title="Pair your PC" onClose={onClose} actions={why}>
      <Voice>
        On the PC, open JARVIS, then Settings, Remote Access. Point the camera at the code it shows.
      </Voice>
      <Needs>{problem}</Needs>
      <Suspense fallback={<div className="pg-finder" />}>
        <QrScanner key={looks} onResult={read} />
      </Suspense>
    </Sheet>
  );
}
