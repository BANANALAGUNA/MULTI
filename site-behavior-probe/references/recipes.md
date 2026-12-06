# Recording recipes

Choose the smallest module set that answers the question. A typical run is 30–60 seconds and contains one user scenario.

## Button or form behavior
- Modules: dispatch (enable), listeners, network, dom, errors.
- Scenario: Start → click once → Stop. Use Element on the button if needed.
- Inspect: click → handler stack → request → resulting DOM update.

## Comments, loading and posting
- Modules: network, dom, listeners, dispatch, errors.
- Start → open comments → load more replies → use a synthetic test comment only if needed → Stop.
- To inspect payload shape, explicitly enable Capture request bodies after confirming that the page and test data are non-sensitive. Use same-origin only unless the user approves a specific additional origin.

## CSS or JavaScript animation
- Modules: animations, dom, listeners, timers, optionally observers.
- Start → trigger animation → use Element on the animated node → Stop.
- Inspect transition/animation events, class/style changes, keyframes and matching CSS rules.

## Infinite scroll and lazy loading
- Modules: observers, network, dom, dispatch.
- Start → scroll through 2–3 batches → Stop.
- Inspect IntersectionObserver settings, requests and inserted nodes.

## SPA navigation
- Modules: navigation, network, dom.
- Start → navigate to 2–3 internal routes → browser Back → Stop.

## Iframe behavior
- First run in the top frame and inspect snapshot iframes[] for src/title/origin candidates.
- Add explicit @match lines for only the relevant iframe URL origins/paths; do not use a global match.
- Reload the page so the userscript runs at document-start in each matching frame.
- Each frame has a separate panel and JSON export. Record the relevant interaction in the frame where it occurs; save logs from both top and child frame if the causal chain crosses them.
- Cross-origin access from the top page is not assumed. If a frame is sandboxed or the extension lacks site access, note it as inaccessible.

## Open or closed Shadow DOM
- Keep @run-at document-start.
- Start before triggering the component that creates the shadow root.
- Inspect observers:attachShadow for host and mode; use Element on an internal node after creation.
- Newly-created closed roots are captured through the patched attachShadow return value. A closed root created before injection cannot be recovered.

## Request payload
- Use only a synthetic test action and a non-sensitive page.
- Enable Capture request bodies in Modules. Default eligible methods are POST/PUT/PATCH and same-origin requests.
- If a legitimate API uses a different origin, add that exact origin to captureBodyOrigins only after explicit approval.
- Stop quickly, inspect the JSON locally, and remove any personal/confidential data before sharing.
