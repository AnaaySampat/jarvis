# tauri-plugin-http 2.5.9, patched for JARVIS

Vendored from crates.io (`tauri-plugin-http` 2.5.9) and wired in through
`[patch.crates-io]` in `src-tauri/Cargo.toml`. Every model call and tool request on the
phone goes through this plugin (`src/brain/tools/httpClient.ts`).

## The change

Upstream `fetch` builds a new `reqwest::Client` for every request (still true in 2.10.0).
A client owns its connection pool, so each request opened a new TCP connection and did a
full TLS handshake, and HTTP/2 was never reused. A chat turn makes two or three model
calls to the same host, so the turn paid that setup two or three times.

The patch keeps one client per client configuration, keyed on (connect timeout, redirect
limit), in the plugin's state (`ClientCache` in `src/commands.rs`):

- Requests with the same settings share the client, and with it the open connections.
- Requests with a proxy or dangerous TLS settings are built per request, as upstream did.
- If sending through a cached client fails at the transport level (for example the network
  changed under an idle connection), that client is dropped, so the next request starts
  a fresh pool. Error statuses (4xx/5xx) are responses, not transport errors, and keep it.
- Nothing else changed: the URL scope checks, headers, `Origin`, cookies (one jar, shared
  as before), body handling and the JavaScript API are the same.

`jarvis_patch_tests` (at the end of `src/commands.rs`) checks the premise against a local
server: three requests through a cached client use one connection, and three requests
with a client each use three. Run `cargo test` in this folder.

## Updating

To move to a newer upstream, download the crate, copy it here, and re-apply the
`JARVIS patch` hunks in `src/lib.rs` and `src/commands.rs`. Drop the vendored copy once
upstream reuses its clients.
