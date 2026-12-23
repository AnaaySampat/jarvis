import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";

/* The camera, looking for a QR code (pairing a PC: pages/devices/PairPc.jsx draws the page
 * around it). Opens the back camera and reads frames with jsQR: the WebView's own getUserMedia
 * works here as it does for the mic, and its permission prompt is Tauri's RustWebChromeClient's
 * (there is no camera command of ours). Calls onResult(text) once, with the first code read.
 */
export default function QrScanner({ onResult }) {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const streamRef = useRef(null);
  const rafRef = useRef(null);
  const doneRef = useRef(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;

    const stop = () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };

    const scanLoop = () => {
      if (cancelled || doneRef.current) return;
      const v = videoRef.current;
      const c = canvasRef.current;
      if (v && c && v.videoWidth) {
        c.width = v.videoWidth;
        c.height = v.videoHeight;
        const ctx = c.getContext("2d");
        ctx.drawImage(v, 0, 0, c.width, c.height);
        const frame = ctx.getImageData(0, 0, c.width, c.height);
        const code = jsQR(frame.data, c.width, c.height);
        if (code?.data) {
          doneRef.current = true;
          stop();
          onResult(code.data);
          return;
        }
      }
      rafRef.current = requestAnimationFrame(scanLoop);
    };

    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        const v = videoRef.current;
        if (v) {
          v.srcObject = stream;
          await v.play().catch(() => {});
        }
        rafRef.current = requestAnimationFrame(scanLoop);
      } catch (e) {
        setError(
          e?.name === "NotAllowedError"
            ? "I’m not allowed to use the camera. Allow it for JARVIS in Android’s settings, then come back."
            : "The camera didn’t open. Close other apps that use it, then come back.",
        );
      }
    })();

    return () => {
      cancelled = true;
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (error)
    return (
      <p className="dv-nocamera" role="alert">
        {error}
      </p>
    );
  return (
    <div className="pg-finder dv-finder" role="img" aria-label="The camera">
      <video ref={videoRef} autoPlay playsInline muted />
      <canvas ref={canvasRef} hidden />
    </div>
  );
}
