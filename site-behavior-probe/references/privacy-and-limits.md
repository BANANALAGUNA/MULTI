# Privacy, safety and limits

## Data the probe avoids by default

- Typed values from input fields and keystrokes.
- Cookie values and localStorage/sessionStorage values (only names/keys and lengths).
- Authorization/Cookie header values (header names only).
- Request bodies: capture is OFF until the user explicitly enables it in the panel.
- URL query values with sensitive-looking names or long values are redacted.

## Request-body capture is sensitive

When the user explicitly enables Capture request bodies:
- Only outgoing fetch/XHR requests are considered.
- Same-origin is allowed by default; other origins require explicit entries in captureBodyOrigins.
- Only configured methods are eligible (default POST, PUT, PATCH).
- Text previews are truncated. Common secret field names in JSON and URL-encoded bodies, bearer/JWT patterns and email addresses in text are masked.
- FormData file entries and binary bodies are not read; only safe metadata is recorded.
- This is heuristic redaction, not data-loss prevention. Unknown secret formats, personal details in free text, proprietary content or credentials under unusual field names can remain visible.
- Request/response bodies for WebSocket/SSE, and HTTP response bodies, are not captured by this feature.

Never enable body capture on banking, medical, mail, password reset, sign-in, payment or other sensitive pages. Ask for explicit user consent and explain what will be collected. Always ask the user to inspect the exported JSON before sharing it. Prefer a minimal test action with synthetic data.

## Frames

- The script has no @noframes directive and can run in matching frames.
- Tampermonkey runs the userscript in a frame only if that frame's URL matches one of the script's explicit @match patterns and the extension is permitted on that origin.
- Same-origin parent access does not grant access to cross-origin frame DOM. To instrument a cross-origin frame, add a narrow @match for its URL and ensure Tampermonkey is allowed on that site.
- Each matching frame creates an independent probe panel and log. Logs are not automatically merged.
- Browser-internal, extension, opaque-origin, sandbox-restricted or otherwise inaccessible frames may not be scriptable. Do not claim universal frame coverage.

## Shadow DOM

- The probe can retain and inspect open or closed ShadowRoot objects returned by attachShadow() after the probe has patched it.
- It can record mutations and select descendants inside those newly-created roots.
- It cannot retrieve a closed root created before injection, or bypass page/browser isolation. document-start improves the chance of seeing creation but timing and manager execution mode matter.

## Other limitations

- Event handlers installed before the probe may not be present in the listener registry.
- Canvas/WebGL pixels, GPU buffers, draw calls and internal scene objects are not decoded.
- CSSOM rules from cross-origin stylesheets may be inaccessible.
- Native browser UI and media internals are not exposed.
- Instrumentation patches page APIs and may affect timing or be detected by a site.

## Safe recording

- Record only the relevant page and one short scenario (30–60 seconds).
- Use synthetic values, not real user data.
- Do not send a log containing private, confidential or authentication data.
- Work only on pages the user is authorized to inspect. Do not bypass login, paywalls, bot protection, download restrictions or access controls.

## If the panel does not appear

1. Confirm Tampermonkey is enabled for the page and Chrome/Edge's Allow User Scripts switch is enabled when required.
2. Confirm the current frame URL matches an explicit @match.
3. Confirm the extension has site access for that frame's origin.
4. Confirm the page is not a browser-internal or unscriptable frame.
5. Inspect the first console error. Do not broaden matches to all websites as a first troubleshooting step.
