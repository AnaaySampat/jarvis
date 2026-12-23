/* Grain.jsx — faint noise over the orb's light. Dark blends show steps on a phone's screen
   without it. One small picture for the whole app, made after the first paint. */

import { useEffect, useRef } from "react";

const SIZE = 128;
let picture = null;

function noise() {
  const c = document.createElement("canvas");
  c.width = c.height = SIZE;
  const pen = c.getContext("2d");
  if (!pen) return "none";
  const d = pen.createImageData(SIZE, SIZE);
  for (let i = 0; i < d.data.length; i += 4) {
    d.data[i] = d.data[i + 1] = d.data[i + 2] = Math.random() * 255;
    d.data[i + 3] = 255;
  }
  pen.putImageData(d, 0, 0);
  return `url(${c.toDataURL()})`;
}

export default function Grain() {
  const el = useRef(null);
  useEffect(() => {
    const later = setTimeout(() => {
      picture ??= noise();
      if (el.current) el.current.style.backgroundImage = picture;
    }, 300);
    return () => clearTimeout(later);
  }, []);
  return <div ref={el} className="ho-grain" />;
}
