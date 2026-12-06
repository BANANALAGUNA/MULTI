---
name: site-behavior-probe
description: "Use when understanding a live website requires browser evidence: click behavior, network requests, DOM changes, CSS/JS animation, lazy loading, infinite scroll, SPA navigation, iframe behavior or component internals. Generate a targeted Tampermonkey probe, ask the user to perform one short scenario, then analyze the saved log. Do not use when static source is sufficient, for browser automation, or to bypass access controls."
---

# Site behavior probe

Do not guess about behavior that depends on the live browser. Generate a focused userscript from assets/probe-template.user.js, let the user run it, and explain only what the log supports.

## Workflow

1. **Try static inspection first.** If public source or supplied HTML/CSS/JS can answer the question, inspect it without a probe.
2. **Choose only relevant modules.** Read references/recipes.md; consult references/modules.md only when module behavior or CONFIG needs clarification.
3. **Prepare the userscript.**
   - Copy assets/probe-template.user.js to /mnt/user-data/outputs/site-probe-<site>.user.js.
   - Set a specific @match for the top-level site. Do not use a global *://*/* match.
   - Do not add @noframes: the script is intended to run in matching frames as well as the top document.
   - For cross-origin iframe coverage, inspect iframe URLs from the page (or ask the user for the relevant frame URL) and add one explicit @match per relevant frame origin/path. A userscript cannot inject into an arbitrary cross-origin frame unless its URL matches the metadata and the userscript manager permits execution there. Do not add broad third-party matches without the user's approval.
   - Keep @run-at document-start. This is important for observing listeners and intercepting newly-created closed Shadow DOM roots.
   - Configure only the needed modules, rootSelector, dispatchEvents, and optional body-capture allowlist.
   - Keep captureBodies: false by default. The user must explicitly enable request-body capture in the panel. If body capture is required, restrict it to the site's own origin and only explicitly approved additional origins.
   - Do not rewrite unrelated template code. If code is changed, validate with node --check <file>.
   - Provide the finished .user.js file.
4. **Give one concise recording scenario.** Usually 4–8 concrete actions and 30–60 seconds. Explain which frame's panel to use. Each matching frame has its own probe panel and produces its own log; logs are not automatically merged.
5. **Privacy.** Ask the user to inspect the saved JSON before sharing. Never ask them to record banking, mail, medical, authentication or other sensitive pages. Do not enable request-body capture unless essential and explicitly approved.
6. **Analyze the log.** Read references/reading-logs.md. Reconstruct action → handler → request → DOM/style effect. Tie every factual conclusion to timestamps and records. Separate proven facts, hypotheses and unknowns. If evidence is insufficient, specify exactly which frame, module or scenario is needed for a second pass.

## Capabilities and hard limits

- **Closed Shadow DOM:** the template wraps Element.prototype.attachShadow and retains references to roots created after the userscript has run. It can then observe DOM mutations and allow element selection inside those roots. It cannot recover a closed root created before injection; document-start reduces but does not eliminate this case. It also cannot bypass browser/process isolation.
- **Iframes:** removing @noframes allows execution in frames whose URL matches an explicit @match. Same-origin access from the parent may be possible, but cross-origin frame content is not readable from the parent. To probe a cross-origin child, add a narrow matching rule for that child's URL and ensure Tampermonkey is allowed on that domain. Some sandboxed, browser-internal, extension, inaccessible or protected frames cannot be instrumented.
- **Request bodies:** the template can capture outgoing textual fetch and XHR request bodies after the user opts in. It limits capture to configured origins and methods, truncates previews, and masks common sensitive field names/patterns. This is best-effort redaction, not a guarantee. Binary bodies are represented by metadata, not contents. Response bodies and WebSocket message contents are not captured by this feature.
- **Canvas/WebGL:** the probe can report canvas elements and inspect surrounding DOM/events/network, but it does not decode rendered pixels, GPU buffers, WebGL draw calls or scene objects.
- Each frame records independently. A separate JSON log is produced by each frame's panel.

## Safety rules

- Work only on pages the user is authorized to inspect. Do not bypass login, paywalls, bot protection, download restrictions or other access controls.
- Never log field values typed by the user, cookies, authorization header values, passwords or authentication secrets.
- Request-body capture is opt-in, restricted by origin/method, size-limited and redacted on a best-effort basis. Do not claim that redaction is complete.
- Do not collect more data than the diagnostic question requires. Do not use broad @match rules unless the user explicitly requests and understands the scope.
- The userscript patches page APIs; if the page behaves differently with it enabled, note that instrumentation may have affected the site.

## Reference files

| Need | File |
|---|---|
| Module selection and short recording scenarios | references/recipes.md |
| Module behavior, panel and CONFIG | references/modules.md |
| Interpret the resulting JSON | references/reading-logs.md |
| Privacy, limitations and troubleshooting | references/privacy-and-limits.md |
