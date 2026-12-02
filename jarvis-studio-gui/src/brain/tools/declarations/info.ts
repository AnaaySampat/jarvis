/**
 * Declarations for the information tools: QR codes, images, weather, news, the user's
 * location pin, places/directions/web search (tier-tailored), and reading web pages.
 */

import type { Capabilities, ToolDeclaration } from "../../types";
import { fn, str } from "./helpers";

/** Place/brand lookup tools, tier-tailored — port of `_location_lookup_tools`. */
function locationTools(cap: Capabilities): ToolDeclaration[] {
  const tools: ToolDeclaration[] = [];
  if (cap.webOk) {
    tools.push(
      fn(
        "web_search",
        "Look something up on the web and ANSWER it directly from live search " +
          "results — no browser opens. Use for current facts (news, prices, " +
          "scores, 'latest'/'today') and brand info." +
          (cap.placesOk
            ? " To find the NEAREST branch of a brand, use find_places."
            : " Also use it to find WHICH branch of a named brand is nearest."),
        { query: str("What to look up.") },
        ["query"],
      ),
    );
  }
  tools.push(
    fn(
      "find_places",
      cap.placesOk
        ? "Find places near the user (categories AND brands) and return the " +
            "nearest with exact distances."
        : "Find places near the user by CATEGORY (restaurants, cafés, ATMs…). " +
            (cap.webOk ? "For a named brand use web_search." : ""),
      { query: str("A category or place/brand name.") },
      ["query"],
    ),
  );
  tools.push(
    fn(
      "get_directions",
      "Precise driving distance + time from the user to a SPECIFIC place.",
      { destination: str("The specific place to measure to.") },
      ["destination"],
    ),
  );
  return tools;
}

/** Pure HTTP / logic tools (port straight from Python); `cap` tailors the lookup tools. */
export function infoTools(cap: Capabilities): ToolDeclaration[] {
  return [
    // ── Pure HTTP / logic tools (port straight from Python) ──
    fn(
      "make_qr_code",
      "Generate a QR code image for a URL or text.",
      { text: str("The exact url or text to encode.") },
      ["text"],
    ),
    fn(
      "generate_image",
      "Draw/create an image from a text description — you CAN do this, it returns a " +
        "real picture the user sees. Use for any 'draw', 'make a picture/logo/" +
        "wallpaper', or 'show me what X looks like' request.",
      { prompt: str("Description of the image.") },
      ["prompt"],
    ),
    fn("get_weather", "Current weather + a few days' forecast for the user."),
    fn("get_news", "Latest news headlines, optionally on a topic.", {
      topic: str("Optional topic or keyword."),
    }),
    fn(
      "set_my_location",
      "Pin or clear the user's location.",
      {
        action: str("'set' or 'clear'.", ["set", "clear"]),
        place: str("The place to pin (for 'set')."),
      },
      ["action"],
    ),
    ...locationTools(cap),
    fn(
      "read_webpage",
      "Read the text of one public web page — to research a topic, open the best two or " +
        "three sources a web_search named and read them, and say which page each fact came " +
        "from. Doesn't run the page's scripts: if a page comes back empty, use another.",
      { url: str("The page's full https:// address.") },
      ["url"],
    ),
  ];
}
