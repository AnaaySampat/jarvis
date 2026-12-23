/* textScale.js — how much larger the phone's own text size makes the words. Android enlarges only
   the words, so whatever is drawn to fit them (the thread down Today, the steps' numbers) takes
   the same factor from --j-scale (theme.css). */
export function readTextScale(doc = document) {
  const line = doc.createElement("span");
  line.textContent = "0";
  line.style.cssText =
    "position:absolute;visibility:hidden;display:block;font-size:100px;line-height:1";
  doc.body.append(line);
  const scale = line.offsetHeight / 100;
  line.remove();
  if (scale > 0) doc.documentElement.style.setProperty("--j-scale", String(scale));
  return scale;
}

/** Now, and on every return: the setting is changed outside the app, which keeps running. */
export function followTextScale(doc = document) {
  const read = () => doc.visibilityState !== "hidden" && readTextScale(doc);
  read();
  doc.addEventListener("visibilitychange", read);
}
