# Reading probe logs

## Structure

Each frame exports its own JSON:
- meta.frame: isTopFrame, sanitized URL, origin, frame name and parent-accessibility flag.
- meta.modules: modules enabled in that frame.
- snapshots[].iframes: iframe URL/title/name, bounds and same-origin accessibility as seen by that frame.
- snapshots[].shadowRoots: known roots created after probe injection, with host and open/closed mode.
- events[]: time-ordered module records. Request payload entries use m: "network", k: "request:body".

t is milliseconds from Start within that frame. Logs from separate frames have separate timing origins.

## Analysis order

1. Check summary.eventCount, dropped, suppressedPerKey and meta.modules.
2. Identify the producing frame from meta.frame. Do not assume the top-frame log contains child-frame activity.
3. Build the action timeline: dispatch → listeners → network → dom / animations.
4. For request bodies, pair network:fetch or network:xhr with the same request id in network:request:body. State clearly if the body was absent, unsupported, binary, disallowed by origin/method, or not captured because opt-in was off.
5. For Shadow DOM, pair observers:attachShadow with DOM records carrying scope: "shadow" and rootHost. No such record does not prove that the component has no Shadow DOM: it may have existed before injection.
6. For iframe chains, compare separate frame logs and use URLs/frame names rather than assuming events share one clock.
7. For animation, correlate event timing with snapshots[].keyframes and element.matchedRules.
8. Distinguish proven, likely and unknown. Every factual claim needs a timestamp/event reference.

## Important cautions

- Absence of an event is not proof that the behavior did not occur: a module may be disabled, a frame may not match, a ShadowRoot may predate injection, or the page may use canvas/WebGL/native rendering.
- Request-body redaction is heuristic. Never echo sensitive payload values into the response. Summarize only relevant field names and data shape.
- Each frame's timestamps begin separately. Do not infer sub-millisecond causal order across logs.

Keep the final explanation focused: describe the mechanism in 5–10 lines, give key timestamps and evidence, and specify the smallest second recording needed when evidence is incomplete.
