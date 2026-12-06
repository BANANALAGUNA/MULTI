# Probe modules and output

Hooks are installed at document-start; most events are recorded only between Start and Stop. The event-listener registry begins collecting at script load so snapshots can include handlers registered before recording starts.

| Module | What it records | When to enable |
|---|---|---|
| dom | Added/removed nodes, attribute changes and text changes in the document and captured Shadow DOM roots | Almost always |
| listeners | addEventListener / removeEventListener: target, type, handler prefix and stack | Find code reacting to an action |
| dispatch | Click/input/submit/drag events without typed values; sampled scroll/wheel/mouse movement | Reconstruct user actions |
| animations | CSS animation/transition events and element.animate() calls | CSS/JS animation |
| timers | setTimeout/setInterval and requestAnimationFrame call-site summary | Timers, polling, JS animation |
| network | fetch, XHR, WebSocket, EventSource, sendBeacon: method, sanitized URL, header names, status, timing and sizes | API behavior, comments, lazy loading |
| network:request:body | Opt-in, truncated and best-effort-redacted textual request-body preview for eligible fetch/XHR requests | Only when request payload structure is essential |
| storage | localStorage/sessionStorage key and value length; cookie names only | Persisted state |
| navigation | pushState/replaceState, popstate, hashchange and lifecycle events | SPA navigation |
| observers | IntersectionObserver/ResizeObserver, customElements.define, attachShadow; new closed roots are retained for DOM observation | Lazy loading, components and Shadow DOM |
| errors | window errors, unhandled rejections and console.error/warn | Failures |

## Frames and Shadow DOM

- @noframes must be absent.
- A matching userscript executes in each frame whose URL matches its @match rules. For cross-origin children, add explicit, narrow @match rules for the child frame URL. Never use a global match merely to capture an unknown iframe.
- Each frame has its own panel, state and JSON file. The report's meta.frame identifies top/frame, URL, origin and frame name. The top frame's snapshot lists discovered iframe URLs and whether same-origin access was possible.
- attachShadow records the host and mode. For roots created after injection, the probe retains the returned ShadowRoot object, observes its DOM and permits element selection inside it even when mode is closed.
- Existing closed roots created before injection cannot be recovered. Keep @run-at document-start.

## Panel

- Start / Stop (Alt+Shift+P): begin/end recording. Stop adds a page snapshot.
- Save / Copy: export the current frame's JSON log.
- Snapshot: capture framework, active animation, keyframes, iframe list and known Shadow DOM roots.
- Element: choose an element; snapshot includes path, attributes, outerHTML (truncated), computed styles, matching CSS rules and known listeners.
- Modules: toggle modules. Includes an explicit Capture request bodies checkbox. Enabling it requires a browser confirmation.
- Reset: clear the log while stopped.

## Request-body capture

Disabled by default. When explicitly enabled:
- Captures only outgoing fetch/XHR request bodies, not responses.
- Allows same-origin requests by default. Additional origins must be explicitly listed in CONFIG.captureBodyOrigins.
- Captures only configured methods (default POST, PUT, PATCH).
- Text/JSON/URL-encoded/FormData textual fields are previewed; JSON keys matching sensitive names are redacted, common bearer/JWT/token patterns and email addresses in text are masked.
- File/FormData binary parts, Blob/binary streams and ArrayBuffer data are represented by metadata or omitted; the probe does not dump binary content.
- bodyMax caps textual preview length. Redaction is heuristic and may miss secrets or personal data. Inspect the log before sharing.

## Useful CONFIG values

| Parameter | Meaning |
|---|---|
| modules | Modules enabled initially |
| rootSelector | Limit DOM logging to a CSS selector |
| dispatchEvents | Event types recorded |
| sampleEvents | Sampling intervals in ms |
| perKeyPerSecond | Anti-noise cap per key |
| maxEvents | Maximum event count (default 20,000) |
| captureBodies | Request-body capture; always false by default |
| captureBodyOrigins | Additional approved request origins |
| captureBodyMethods | HTTP methods eligible for body capture |
| bodyMax | Maximum text preview length |
| maxShadowRoots | Maximum retained ShadowRoot references |
| autoStart | Start at page load |

window.__siteProbe exposes start(), stop(), report(), snapshot(), save() and copy() in the current frame only.
