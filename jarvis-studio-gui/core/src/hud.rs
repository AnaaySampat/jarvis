//! The `hud` domain: the home screen's look and layout. Port of the pure half of
//! `src/brain/mobile/screenConfig.ts` (its tests run against this module).
//!
//! Every look setting ends up in the HUD's CSS, so [`clean_look`] is the gate: it keeps
//! only valid values and drops the rest. The facade keeps the storage (load, save, the
//! reset) and the top-bar cleaning (`topBarConfig.ts`); this module decides what a
//! patch or a `customize_screen` call changes.
//!
//! Values arrive as the JSON the facade holds, so a stored config is passed through
//! untouched apart from the keys a patch sets.

use crate::bridge::{run, try_run, unknown, CoreError};
use crate::js;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

pub(crate) fn dispatch(name: &str, args: Value) -> Result<Value, CoreError> {
    match name {
        "clean_look" => run(args, |(d,): (Value,)| Value::Object(clean_look(&d))),
        "match_theme" => run(args, |(v,): (Value,)| match_theme(&v)),
        "apply_patch" => run(args, |(prev, patch): (Value, Value)| {
            Value::Object(apply_patch(&prev, &patch))
        }),
        "move_in_column" => try_run(args, |(order, panel, delta): (Value, Value, i64)| {
            move_in_column(&order, &panel, delta)
        }),
        "screen_action" => try_run(args, |(call, cfg): (ScreenArgs, Value)| {
            screen_action(&call, &cfg)
        }),
        _ => unknown(name),
    }
}

/// Cards the home screen leaves off until they're switched on.
const PANELS_OFF: [&str; 4] = ["system", "power", "network", "terminal"];

/// The built-in look presets (`SCREEN_PRESETS`), in the key order the TypeScript wrote.
fn builtin_preset(id: &str) -> Option<Map<String, Value>> {
    let entries: [(&str, Value); 6] = match id {
        "modern" => [
            ("font", "clean".into()),
            ("corners", 14.into()),
            ("glow", 40.into()),
            ("cards", "clean".into()),
            ("core", "orb".into()),
            ("gauges", "bars".into()),
        ],
        "ironman" => [
            ("font", "hud".into()),
            ("corners", 3.into()),
            ("glow", 100.into()),
            ("cards", "hud".into()),
            ("core", "reactor".into()),
            ("gauges", "rings".into()),
        ],
        _ => return None,
    };
    Some(
        entries
            .into_iter()
            .map(|(k, v)| (k.to_owned(), v))
            .collect(),
    )
}

/// The look before anything is changed (`DEFAULT_LOOK`).
fn default_look() -> Map<String, Value> {
    let mut look = Map::new();
    look.insert("accent".into(), "#00e5ff".into());
    look.insert("accent2".into(), "#6fe9ff".into());
    look.insert("rgb".into(), Value::from(vec![0, 229, 255]));
    look.insert("background".into(), "3d".into());
    look.insert("density".into(), "normal".into());
    look.extend(builtin_preset("modern").unwrap_or_default());
    look
}

const LOOK_KEYS: [&str; 10] = [
    "accent",
    "accent2",
    "background",
    "image",
    "font",
    "corners",
    "glow",
    "cards",
    "core",
    "gauges",
];

/// Named accent themes → [accent, accent2], in the order a phrase is searched.
const THEMES: [(&str, &str, &str); 13] = [
    ("cyan", "#00e5ff", "#6fe9ff"),
    ("blue", "#3b82f6", "#93c5fd"),
    ("amber", "#ffb648", "#ffd591"),
    ("gold", "#ffd24a", "#ffe89a"),
    ("red", "#ff4d57", "#ff9197"),
    ("crimson", "#ff2d55", "#ff8095"),
    ("green", "#22e39a", "#8bf0cb"),
    ("lime", "#9ee64d", "#caf29a"),
    ("purple", "#a872ff", "#cdaaff"),
    ("magenta", "#ff5cf0", "#ffa9f6"),
    ("pink", "#ff77c8", "#ffb3e0"),
    ("orange", "#ff8a3d", "#ffbb85"),
    ("white", "#e8f4ff", "#ffffff"),
];

const CHOICES: [(&str, &[&str]); 5] = [
    (
        "background",
        &["grid", "solid", "aurora", "minimal", "3d", "image"],
    ),
    ("font", &["clean", "hud"]),
    ("cards", &["clean", "hud"]),
    ("core", &["orb", "reactor"]),
    ("gauges", &["bars", "rings"]),
];
const RANGES: [(&str, f64, f64); 2] = [("corners", 0.0, 24.0), ("glow", 0.0, 100.0)];
/// A background picture is kept inline, at most this many UTF-16 units.
const IMAGE_MAX: usize = 2_000_000;

const DEFAULT_LEFT: [&str; 3] = ["system", "power", "agenda"];
const DEFAULT_RIGHT: [&str; 3] = ["weather", "network", "terminal"];

/// `/^#[0-9a-f]{6}$/`.
fn is_hex6(s: &str) -> bool {
    s.len() == 7
        && s.starts_with('#')
        && s[1..]
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// `/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/`.
fn is_inline_image(s: &str) -> bool {
    let Some(rest) = s.strip_prefix("data:image/") else {
        return false;
    };
    let Some(body) = ["png", "jpeg", "webp", "gif"]
        .iter()
        .find_map(|kind| rest.strip_prefix(kind)?.strip_prefix(";base64,"))
    else {
        return false;
    };
    let data = body.trim_end_matches('=');
    let padding = body.len() - data.len();
    padding <= 2
        && !data.is_empty()
        && data
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')
}

fn hex_rgb(hex: &str) -> Value {
    let channel = |i: usize| {
        hex.get(i..i + 2)
            .and_then(|h| u8::from_str_radix(h, 16).ok())
            .unwrap_or(0)
    };
    Value::from(vec![channel(1), channel(3), channel(5)])
}

/// `String(x ?? "").trim().toLowerCase()`.
fn lower_text(v: Option<&Value>) -> String {
    js::trim(&js::string_or_empty(v)).to_lowercase()
}

/// A colour → `[accent, accent2]`: a theme's name exactly, or a hex code (its second
/// colour empty); `null` for anything else. No phrase is searched for a theme word:
/// the tool offers the names as choices. Only the theme table's own names count (the
/// TS also answered `"constructor"` with `Object`'s constructor).
pub fn match_theme(value: &Value) -> Value {
    let v = lower_text(Some(value));
    if v.is_empty() {
        return Value::Null;
    }
    let pair = |a: &str, b: &str| Value::from(vec![a.to_owned(), b.to_owned()]);
    if let Some((_, a, b)) = THEMES.iter().find(|(name, _, _)| *name == v) {
        return pair(a, b);
    }
    let hex = if v.starts_with('#') {
        v.clone()
    } else {
        format!("#{v}")
    };
    if is_hex6(&hex) {
        return pair(&hex, "");
    }
    Value::Null
}

/// The valid look settings in `d` (a patch, a saved preset or an imported theme),
/// normalised; everything else is dropped.
pub fn clean_look(d: &Value) -> Map<String, Value> {
    let mut out = Map::new();
    let Some(src) = d.as_object() else {
        return out;
    };
    for key in ["accent", "accent2"] {
        let v = lower_text(src.get(key));
        let hex = if v.starts_with('#') {
            v
        } else {
            format!("#{v}")
        };
        if is_hex6(&hex) {
            out.insert(key.into(), hex.into());
        }
    }
    for (key, options) in CHOICES {
        if let Some(Value::String(s)) = src.get(key) {
            if options.contains(&s.as_str()) {
                out.insert(key.into(), s.clone().into());
            }
        }
    }
    for (key, lo, hi) in RANGES {
        match src.get(key) {
            None => {}
            Some(Value::String(s)) if s.is_empty() => {}
            Some(v) => {
                let n = js::number_of(v);
                if n.is_finite() {
                    let clamped = js::math_round(n).clamp(lo, hi);
                    // In range, whole and finite: an exact integer.
                    #[allow(clippy::cast_possible_truncation)]
                    out.insert(key.into(), Value::from(clamped as i64));
                }
            }
        }
    }
    if let Some(Value::String(img)) = src.get("image") {
        if img.is_empty() || (js::utf16_len(img) <= IMAGE_MAX && is_inline_image(img)) {
            out.insert("image".into(), img.clone().into());
        }
    }
    if let Some(Value::String(accent)) = out.get("accent") {
        let rgb = hex_rgb(accent);
        out.insert("rgb".into(), rgb);
    }
    out
}

/// A preset name as typed: words separated by single spaces, at most 40 UTF-16 units.
fn preset_name(v: Option<&Value>) -> String {
    let text = js::string_or_empty(v);
    let words: Vec<&str> = text
        .split(js::is_js_space)
        .filter(|w| !w.is_empty())
        .collect();
    js::utf16_slice(&words.join(" "), 0, 40)
}

fn presets_of(cfg: &Map<String, Value>) -> Vec<Value> {
    match cfg.get("presets") {
        Some(Value::Array(items)) => items.clone(),
        _ => Vec::new(),
    }
}

fn name_of(preset: &Value) -> String {
    preset_name(preset.get("name")).to_lowercase()
}

/// A saved preset's look by name (any case), else a built-in one; empty if none.
fn find_preset(name: Option<&Value>, cfg: &Map<String, Value>) -> Map<String, Value> {
    let n = preset_name(name).to_lowercase();
    if n.is_empty() {
        return Map::new();
    }
    if let Some(saved) = presets_of(cfg).iter().find(|p| name_of(p) == n) {
        return clean_look(saved);
    }
    let id: String = n.chars().filter(|c| !js::is_js_space(*c)).collect();
    builtin_preset(&id).unwrap_or_default()
}

fn store_preset(cfg: &Map<String, Value>, name: &str, look: Map<String, Value>) -> Value {
    let wanted = name.to_lowercase();
    let mut presets: Vec<Value> = presets_of(cfg)
        .into_iter()
        .filter(|p| name_of(p) != wanted)
        .collect();
    let mut entry = Map::new();
    entry.insert("name".into(), name.into());
    entry.extend(look);
    presets.push(Value::Object(entry));
    Value::Array(presets)
}

/// Whether a home card shows: as set, else on unless it is one of [`PANELS_OFF`].
fn panel_shown(panels: &Map<String, Value>, key: &str) -> bool {
    match panels.get(key) {
        None | Some(Value::Null) => !PANELS_OFF.contains(&key),
        Some(v) => truthy(v),
    }
}

/// `Boolean(x)`.
fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// `{...x}` for a stored value: an object's own keys, nothing for anything else.
fn spread(v: Option<&Value>) -> Map<String, Value> {
    match v {
        Some(Value::Object(m)) => m.clone(),
        _ => Map::new(),
    }
}

/// Apply a (partial) patch to the stored config `prev` and return the new config:
/// the look keys (through [`clean_look`]), presets (`style` built-in, `preset` by
/// name, `save_preset` the current look, `delete_preset`, `import_preset` a theme:
/// saved, then applied), `density`, `panels` (true / false / "toggle") and a whole
/// `order`. `reset` and `topBar` are the facade's (storage and `topBarConfig.ts`).
pub fn apply_patch(prev: &Value, patch: &Value) -> Map<String, Value> {
    let prev = spread(Some(prev));
    let patch = spread(Some(patch));
    let mut next = prev.clone();

    let style = match patch.get("style") {
        None | Some(Value::Null) => String::new(),
        Some(v) => js::string_of(v),
    };
    let mut look = builtin_preset(&style).unwrap_or_default();
    if patch.get("preset").is_some_and(truthy) {
        look.extend(find_preset(patch.get("preset"), &next));
    }
    let import = patch.get("import_preset").cloned().unwrap_or(Value::Null);
    let imported = clean_look(&import);
    if !imported.is_empty() {
        let mut name = preset_name(import.get("name"));
        if name.is_empty() {
            name = "Imported theme".into();
        }
        let presets = store_preset(&next, &name, imported.clone());
        next.insert("presets".into(), presets);
        look.extend(imported);
    }
    // A colour by name ("amber") is a theme: both its colours.
    let named = match patch.get("accent") {
        Some(Value::String(a)) if !a.starts_with('#') => match_theme(&Value::from(a.as_str())),
        _ => Value::Null,
    };
    let given = if let Value::Array(pair) = &named {
        let mut with_theme = patch.clone();
        with_theme.insert(
            "accent".into(),
            pair.first().cloned().unwrap_or(Value::Null),
        );
        let accent2 = match patch.get("accent2") {
            None | Some(Value::Null) => pair.get(1).cloned().unwrap_or(Value::Null),
            Some(v) => v.clone(),
        };
        with_theme.insert("accent2".into(), accent2);
        Value::Object(with_theme)
    } else {
        Value::Object(patch.clone())
    };
    look.extend(clean_look(&given));
    let accent2_given = patch.get("accent2").is_some_and(truthy);
    if look.get("accent").is_some_and(truthy)
        && !look.get("accent2").is_some_and(truthy)
        && !accent2_given
    {
        // One colour given: the second is a lighter shade of it.
        if let Some(Value::Array(rgb)) = look.get("rgb") {
            let shade: String = rgb
                .iter()
                .map(|c| {
                    let c = c.as_f64().unwrap_or(0.0);
                    let v = c + js::math_round((255.0 - c) * 0.42);
                    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                    let v = v.clamp(0.0, 255.0) as u8;
                    format!("{v:02x}")
                })
                .collect();
            look.insert("accent2".into(), format!("#{shade}").into());
        }
    }
    next.extend(look);

    let save_as = preset_name(patch.get("save_preset"));
    if !save_as.is_empty() {
        let mut current = default_look();
        current.extend(next.clone());
        let picked: Map<String, Value> = LOOK_KEYS
            .iter()
            .filter_map(|k| current.get(*k).map(|v| ((*k).to_owned(), v.clone())))
            .collect();
        let presets = store_preset(&next, &save_as, clean_look(&Value::Object(picked)));
        next.insert("presets".into(), presets);
    }
    let delete = preset_name(patch.get("delete_preset")).to_lowercase();
    if !delete.is_empty() {
        let kept: Vec<Value> = presets_of(&next)
            .into_iter()
            .filter(|p| name_of(p) != delete)
            .collect();
        next.insert("presets".into(), Value::Array(kept));
    }
    if let Some(Value::String(d)) = patch.get("density") {
        if d == "normal" || d == "compact" {
            next.insert("density".into(), d.clone().into());
        }
    }
    if let Some(panels) = patch.get("panels").filter(|p| truthy(p)) {
        let mut cur = spread(prev.get("panels"));
        let entries: Vec<(String, Value)> = match panels {
            Value::Object(m) => m.iter().map(|(k, v)| (k.clone(), v.clone())).collect(),
            Value::Array(items) => items
                .iter()
                .enumerate()
                .map(|(i, v)| (i.to_string(), v.clone()))
                .collect(),
            _ => Vec::new(),
        };
        for (name, v) in entries {
            let on = if v.as_str() == Some("toggle") {
                !panel_shown(&cur, &name)
            } else {
                truthy(&v)
            };
            cur.insert(name, on.into());
        }
        next.insert("panels".into(), Value::Object(cur));
    }
    if let Some(order) = patch.get("order").filter(|o| truthy(o)) {
        let prev_order = prev.get("order");
        // `patch.order.left ?? prev.order?.left`: a stored null stays null.
        let side = |key: &str| match order.get(key) {
            None | Some(Value::Null) => prev_order.and_then(|o| o.get(key)).cloned(),
            Some(v) => Some(v.clone()),
        };
        let mut merged = Map::new();
        for key in ["left", "right"] {
            if let Some(v) = side(key) {
                merged.insert(key.into(), v);
            }
        }
        next.insert("order".into(), Value::Object(merged));
    }
    next
}

/// A rail as stored, else its default. A string spreads into its characters (as
/// `[..."abc"]` does); anything else can't be a rail.
fn rail(order: &Value, key: &str, default: &[&str]) -> Result<Vec<Value>, String> {
    match order.get(key) {
        None | Some(Value::Null) => Ok(default.iter().map(|s| Value::from(*s)).collect()),
        Some(Value::Array(items)) => Ok(items.clone()),
        Some(Value::String(s)) => Ok(s.chars().map(|c| Value::from(c.to_string())).collect()),
        Some(_) => Err(format!("order.{key} is not a list")),
    }
}

/// The left and right rails, as a JSON object.
#[derive(Debug, Serialize, PartialEq)]
pub struct Rails {
    pub left: Vec<Value>,
    pub right: Vec<Value>,
}

/// Move a panel one place up (-1) or down (+1) in the phone's single column: the left
/// rail, then the right. Each rail keeps its length, so a panel crossing the boundary
/// trades rails with its neighbour. Past either end, or for a panel not in either
/// rail, nothing moves.
pub fn move_in_column(order: &Value, panel: &Value, delta: i64) -> Result<Rails, String> {
    let left = rail(order, "left", &DEFAULT_LEFT)?;
    let right = rail(order, "right", &DEFAULT_RIGHT)?;
    let split = left.len();
    let mut all: Vec<Value> = left.iter().chain(right.iter()).cloned().collect();
    // indexOf: strict equality, so only a string panel can match a string entry.
    let found = all.iter().position(|p| strict_eq(p, panel));
    let target = found.and_then(|i| i64::try_from(i).ok()).map(|i| i + delta);
    let (Some(i), Some(j)) = (found, target.and_then(|j| usize::try_from(j).ok())) else {
        return Ok(Rails { left, right });
    };
    if j >= all.len() {
        return Ok(Rails { left, right });
    }
    all.swap(i, j);
    let right = all.split_off(split);
    Ok(Rails { left: all, right })
}

/// `a === b` for JSON values: primitives by value, objects and arrays never.
fn strict_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::String(x), Value::String(y)) => x == y,
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Bool(x), Value::Bool(y)) => x == y,
        (Value::Null, Value::Null) => true,
        _ => false,
    }
}

/// What a `customize_screen` call does. The facade carries it out: it reads the stored
/// config for `get`, clears it for `reset`, and applies a `patch` through
/// [`apply_patch`].
#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ScreenStep {
    Get { summary: String },
    Reset { summary: String },
    Patch { patch: Value, summary: String },
    Fail { summary: String },
}

/// The model's verbs → the short internal names (the schema and the branches shared
/// no value once, so every call failed; both names work).
/// A `customize_screen` call: typed choices, as the tool declares them.
#[derive(Debug, Default, Deserialize)]
pub struct ScreenArgs {
    /// One of the tool's actions; none reads the current layout.
    #[serde(default, rename = "do")]
    pub action: String,
    /// A theme name from [`THEMES`].
    #[serde(default)]
    pub colour: String,
    /// `#RRGGBB`, for a colour no theme has.
    #[serde(default)]
    pub hex: String,
    /// A built-in style: "modern" or "ironman".
    #[serde(default)]
    pub style: String,
    /// A saved theme's name.
    #[serde(default)]
    pub preset: String,
    #[serde(default)]
    pub background: String,
    #[serde(default)]
    pub density: String,
    /// A home card's id ([`DEFAULT_LEFT`], [`DEFAULT_RIGHT`]).
    #[serde(default)]
    pub panel: String,
    /// "up", "down", "left" or "right".
    #[serde(default)]
    pub direction: String,
}

/// Decide a `customize_screen` tool call against the stored config `cfg` (`null` when
/// none is stored). Each setting is matched exactly: the model picks from the declared
/// choices, so nothing here reads a phrase.
pub fn screen_action(args: &ScreenArgs, cfg: &Value) -> Result<ScreenStep, String> {
    let a = if args.action.is_empty() {
        "get"
    } else {
        args.action.as_str()
    };
    let stored = spread(Some(cfg));
    let fail = |s: &str| Ok(ScreenStep::Fail { summary: s.into() });
    let patch = |patch: Value, summary: &str| {
        Ok(ScreenStep::Patch {
            patch,
            summary: summary.into(),
        })
    };
    let updated = "Updated your home screen.";
    match a {
        "get" => {
            let summary = if !truthy(cfg) {
                "Using the default layout."
            } else {
                "Here's your current home-screen layout."
            };
            return Ok(ScreenStep::Get {
                summary: summary.into(),
            });
        }
        "reset" => {
            return Ok(ScreenStep::Reset {
                summary: "Put your home screen back to the default layout.".into(),
            })
        }
        "show_all" | "hide_all" => {
            let order = stored.get("order").cloned().unwrap_or(Value::Null);
            let mut names = rail(&order, "left", &DEFAULT_LEFT)?;
            names.extend(rail(&order, "right", &DEFAULT_RIGHT)?);
            let on = a == "show_all";
            let panels: Map<String, Value> = names
                .iter()
                .map(|p| (js::string_of(p), Value::Bool(on)))
                .collect();
            let mut p = Map::new();
            p.insert("panels".into(), Value::Object(panels));
            let summary = if on {
                "Showed every panel."
            } else {
                "Hid every panel."
            };
            return patch(Value::Object(p), summary);
        }
        _ => {}
    }
    let one = |key: &str, v: Value| {
        let mut m = Map::new();
        m.insert(key.into(), v);
        Value::Object(m)
    };
    let panel = args.panel.as_str();
    let known_panel = DEFAULT_LEFT.contains(&panel) || DEFAULT_RIGHT.contains(&panel);
    let panels = |state: Value| one("panels", one(panel, state));
    let backgrounds = CHOICES.first().map_or(&[][..], |(_, o)| *o);
    match (a, args.direction.as_str()) {
        ("set_theme", _) => {
            let hex = lower_text(Some(&Value::from(args.hex.as_str())));
            let hex = if hex.is_empty() || hex.starts_with('#') {
                hex
            } else {
                format!("#{hex}")
            };
            let pair = THEMES
                .iter()
                .find(|(name, _, _)| *name == args.colour)
                .map(|(_, a, b)| ((*a).to_owned(), (*b).to_owned()))
                .or_else(|| is_hex6(&hex).then(|| (hex, String::new())));
            let Some((accent, accent2)) = pair else {
                return fail("Pick one of the theme colours, or give a hex code (#RRGGBB).");
            };
            let mut p = Map::new();
            p.insert("accent".into(), accent.into());
            if !accent2.is_empty() {
                p.insert("accent2".into(), accent2.into());
            }
            patch(Value::Object(p), updated)
        }
        ("set_style", _) => match args.style.as_str() {
            "ironman" => patch(one("style", "ironman".into()), "Iron Man display online."),
            "modern" => patch(
                one("style", "modern".into()),
                "Switched to the modern display.",
            ),
            _ if !args.preset.is_empty()
                && !find_preset(Some(&Value::from(args.preset.as_str())), &stored).is_empty() =>
            {
                patch(one("preset", args.preset.as_str().into()), updated)
            }
            _ => fail("The style can be modern or Iron Man, or one of your saved themes."),
        },
        ("set_background", _)
            if backgrounds.contains(&args.background.as_str()) && args.background != "image" =>
        {
            patch(one("background", args.background.as_str().into()), updated)
        }
        ("set_density", _) if args.density == "normal" || args.density == "compact" => {
            patch(one("density", args.density.as_str().into()), updated)
        }
        ("toggle_panel", _) if known_panel => patch(panels("toggle".into()), updated),
        ("hide_panel", _) if known_panel => patch(panels(false.into()), updated),
        ("show_panel", _) if known_panel => patch(panels(true.into()), updated),
        ("move_panel", direction @ ("up" | "down")) if known_panel => {
            let order = stored.get("order").cloned().unwrap_or(Value::Null);
            let delta = if direction == "up" { -1 } else { 1 };
            let rails = move_in_column(&order, &Value::from(panel), delta)?;
            let order = serde_json::to_value(rails).map_err(|e| e.to_string())?;
            patch(one("order", order), updated)
        }
        ("move_panel", direction @ ("left" | "right")) if known_panel => {
            let order = stored.get("order").cloned().unwrap_or(Value::Null);
            let mut left = rail(&order, "left", &DEFAULT_LEFT)?;
            let mut right = rail(&order, "right", &DEFAULT_RIGHT)?;
            let me = Value::from(panel);
            let (from, to) = if direction == "left" {
                (&mut right, &mut left)
            } else {
                (&mut left, &mut right)
            };
            from.retain(|p| !strict_eq(p, &me));
            to.retain(|p| !strict_eq(p, &me));
            to.push(me);
            let rails = serde_json::to_value(Rails { left, right }).map_err(|e| e.to_string())?;
            patch(one("order", rails), updated)
        }
        _ => fail("I didn't understand that screen customisation."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn clean_look_keeps_only_valid_settings() {
        let look = clean_look(&json!({
            "accent": " FF8800 ", "accent2": "nope", "background": "3d", "font": "comic",
            "corners": "30", "glow": -4.6, "image": "javascript:alert(1)", "extra": 1
        }));
        assert_eq!(
            Value::Object(look),
            json!({"accent": "#ff8800", "background": "3d", "corners": 24, "glow": 0, "rgb": [255, 136, 0]})
        );
        assert_eq!(
            Value::Object(clean_look(&json!({"corners": null, "glow": ""}))),
            json!({"corners": 0})
        );
        assert!(clean_look(&json!([1, 2])).is_empty());
        assert!(clean_look(&json!("cyan")).is_empty());
        let png = "data:image/png;base64,iVBORw0KGgo=";
        assert_eq!(
            clean_look(&json!({ "image": png })).get("image"),
            Some(&json!(png))
        );
        assert!(clean_look(&json!({"image": "data:image/svg+xml;base64,PHN2Zz4="})).is_empty());
        assert!(clean_look(&json!({"image": "data:image/png;base64,abc==="})).is_empty());
    }

    #[test]
    fn themes_match_by_name_or_hex() {
        assert_eq!(match_theme(&json!("Amber")), json!(["#ffb648", "#ffd591"]));
        assert_eq!(match_theme(&json!("12ab34")), json!(["#12ab34", ""]));
        assert_eq!(match_theme(&json!("make it red please")), Value::Null);
        assert_eq!(match_theme(&json!("reddish")), Value::Null);
        assert_eq!(match_theme(&json!("constructor")), Value::Null);
        assert_eq!(match_theme(&json!(null)), Value::Null);
    }

    #[test]
    fn a_named_colour_brings_its_pair_and_one_hex_a_lighter_shade() {
        let next = apply_patch(&json!({}), &json!({"accent": "green"}));
        assert_eq!(next.get("accent2"), Some(&json!("#8bf0cb")));
        let next = apply_patch(&json!({}), &json!({"accent": "#000000"}));
        assert_eq!(next.get("accent2"), Some(&json!("#6b6b6b")));
    }

    #[test]
    fn panels_toggle_against_their_defaults() {
        let next = apply_patch(
            &json!({"panels": {"weather": false}}),
            &json!({"panels": {"weather": "toggle", "system": "toggle", "agenda": 0}}),
        );
        assert_eq!(
            next.get("panels"),
            Some(&json!({"weather": true, "system": true, "agenda": false}))
        );
    }

    #[test]
    fn presets_save_apply_and_delete_by_name() {
        let saved = apply_patch(
            &json!({"accent": "#ff0000", "rgb": [255, 0, 0]}),
            &json!({"save_preset": "  My   Red "}),
        );
        let presets = saved.get("presets").cloned().unwrap_or_default();
        assert_eq!(presets[0]["name"], json!("My Red"));
        assert_eq!(presets[0]["accent"], json!("#ff0000"));
        assert_eq!(presets[0]["core"], json!("orb"));
        let applied = apply_patch(&Value::Object(saved.clone()), &json!({"preset": "my red"}));
        assert_eq!(applied.get("accent"), Some(&json!("#ff0000")));
        let gone = apply_patch(&Value::Object(saved), &json!({"delete_preset": "MY RED"}));
        assert_eq!(gone.get("presets"), Some(&json!([])));
    }

    #[test]
    fn moving_in_the_column_trades_rails_at_the_boundary() {
        let rails = move_in_column(&json!(null), &json!("agenda"), 1);
        assert_eq!(
            rails,
            Ok(Rails {
                left: vec![json!("system"), json!("power"), json!("weather")],
                right: vec![json!("agenda"), json!("network"), json!("terminal")],
            })
        );
        let still = move_in_column(&json!(null), &json!("system"), -1);
        assert_eq!(still.map(|r| r.left[0].clone()), Ok(json!("system")));
        assert!(move_in_column(&json!({"left": 5}), &json!("x"), 1).is_err());
    }

    #[test]
    fn screen_actions_decide_without_touching_storage() {
        let call = |v: Value| {
            let args: ScreenArgs = serde_json::from_value(v).unwrap_or_default();
            screen_action(&args, &Value::Null)
        };
        let fails = |v: Value| matches!(call(v), Ok(ScreenStep::Fail { .. }));
        assert_eq!(
            call(json!({})),
            Ok(ScreenStep::Get {
                summary: "Using the default layout.".into()
            })
        );
        assert_eq!(
            call(json!({"do": "set_style", "style": "ironman"})),
            Ok(ScreenStep::Patch {
                patch: json!({"style": "ironman"}),
                summary: "Iron Man display online.".into()
            })
        );
        assert_eq!(
            call(json!({"do": "set_theme", "colour": "red"})),
            Ok(ScreenStep::Patch {
                patch: json!({"accent": "#ff4d57", "accent2": "#ff9197"}),
                summary: "Updated your home screen.".into()
            })
        );
        assert_eq!(
            call(json!({"do": "set_theme", "hex": "12AB9f"})),
            Ok(ScreenStep::Patch {
                patch: json!({"accent": "#12ab9f"}),
                summary: "Updated your home screen.".into()
            })
        );
        // Words are no setting: a phrase, a style said as a description, an unknown card.
        assert!(fails(
            json!({"do": "set_theme", "colour": "dark red please"})
        ));
        assert!(fails(json!({"do": "set_theme", "colour": "plaid"})));
        assert!(fails(json!({"do": "set_style", "style": "Stark classic"})));
        assert!(fails(json!({"do": "set_style", "preset": "never saved"})));
        assert!(fails(
            json!({"do": "set_background", "background": "image"})
        ));
        assert!(fails(json!({"do": "hide_panel", "panel": "the clock"})));
        assert!(fails(
            json!({"do": "move_panel", "panel": "weather", "direction": "aside"})
        ));
        // The old internal action names are gone with the aliases.
        assert!(fails(json!({"do": "accent", "colour": "red"})));
        assert_eq!(
            call(json!({"do": "move_panel", "panel": "weather", "direction": "left"})),
            Ok(ScreenStep::Patch {
                patch: json!({"order": {
                    "left": ["system", "power", "agenda", "weather"],
                    "right": ["network", "terminal"]
                }}),
                summary: "Updated your home screen.".into()
            })
        );
    }
}
