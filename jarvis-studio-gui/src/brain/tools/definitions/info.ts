/**
 * The information tools: QR codes, images, weather, news, the user's location pin,
 * places/directions/web search (worded for the keys present), and reading web pages.
 */

import { str, type ToolDef } from "./define";

/** Pure HTTP / logic tools (port straight from Python), in palette order. */
export const INFO_TOOLS: ToolDef[] = [
  {
    name: "make_qr_code",
    description: "Generate a QR code image for a URL or text.",
    params: { text: str("The exact url or text to encode.") },
    required: ["text"],
    group: "media",
    lower: (a) => ({ type: "qr_code", text: a.text ?? "" }),
  },
  {
    name: "generate_image",
    description:
      "Draw/create an image from a text description — you CAN do this, it returns a " +
      "real picture the user sees. Use for any 'draw', 'make a picture/logo/" +
      "wallpaper', or 'show me what X looks like' request.",
    params: { prompt: str("Description of the image.") },
    required: ["prompt"],
    group: "media",
    // The image model is Gemini's.
    offered: (f) => f.geminiKey,
    lower: (a) => ({ type: "generate_image", prompt: a.prompt ?? "" }),
  },
  {
    name: "get_weather",
    description: "Current weather + a few days' forecast for the user.",
    lower: () => ({ type: "weather" }),
  },
  {
    name: "get_news",
    description: "Latest news headlines, optionally on a topic.",
    params: { topic: str("Optional topic or keyword.") },
    group: "system",
    lower: (a) => ({ type: "news", topic: a.topic ?? "" }),
  },
  {
    name: "set_my_location",
    description: "Pin or clear the user's location.",
    params: {
      action: str("'set' or 'clear'.", ["set", "clear"]),
      place: str("The place to pin (for 'set')."),
    },
    required: ["action"],
    group: "places",
    lower: (a) => ({ type: "set_location", do: a.action ?? "set", place: a.place ?? "" }),
  },
  // ── Place/brand lookups, worded for the keys present (port of `_location_lookup_tools`) ──
  {
    name: "web_search",
    description: ({ cap }) =>
      "Look something up on the web and ANSWER it directly from live search " +
      "results, on this phone — no browser opens. Use for current facts (news, prices, " +
      "scores, 'latest'/'today') and brand info, and whenever the user asks to " +
      "search the browser, Google or the web for something: answer it with this." +
      (cap.placesOk
        ? " To find the NEAREST branch of a brand, use find_places."
        : " Also use it to find WHICH branch of a named brand is nearest."),
    params: { query: str("What to look up.") },
    required: ["query"],
    offered: ({ cap }) => cap.webOk,
    lower: (a) => ({ type: "search_web", query: a.query ?? "" }),
  },
  {
    name: "find_places",
    description: ({ cap }) =>
      cap.placesOk
        ? "Find places near the user (categories AND brands) and return the " +
          "nearest with exact distances."
        : "Find places near the user by CATEGORY (restaurants, cafés, ATMs…). " +
          (cap.webOk ? "For a named brand use web_search." : ""),
    params: { query: str("A category or place/brand name.") },
    required: ["query"],
    group: "places",
    lower: (a) => ({ type: "places", query: a.query ?? "" }),
  },
  {
    name: "get_directions",
    description: "Precise driving distance + time from the user to a SPECIFIC place.",
    params: { destination: str("The specific place to measure to.") },
    required: ["destination"],
    group: "places",
    lower: (a) => ({ type: "directions", destination: a.destination ?? "" }),
  },
  {
    name: "read_webpage",
    description:
      "Read the text of one public web page — to research a topic, open the best two or " +
      "three sources a web_search named and read them, and say which page each fact came " +
      "from. Doesn't run the page's scripts: if a page comes back empty, use another.",
    params: { url: str("The page's full https:// address.") },
    required: ["url"],
    group: "web",
    lower: (a) => ({ type: "read_webpage", url: a.url ?? "" }),
  },
];
