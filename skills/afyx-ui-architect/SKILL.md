---
name: afyx-ui-architect
description: Review or implement user interfaces, design systems, responsive layouts, and accessibility. Activate for explicit UI engineering tasks or approved manual selection. Exclude backend-only, API, schema, infrastructure, and text-only edits.
metadata:
  version: "1.1.0"
---

# Afyx UI Architect

1. Identify the affected user flow, states, and existing components. Locate the tokens for typography, spacing, color, and semantic feedback before introducing any new style. Complete this step when each planned change has an existing component or a concrete reason for a new one.
2. Define which content and actions stay visible as the viewport changes. Choose breakpoints around the content, and check narrow, wide, zoomed, and long-content cases for overflow and reflow. Complete this step when essential content and actions remain usable across the supported layouts.
3. Review semantic structure, labels, keyboard order, visible focus, contrast, and reduced-motion behavior. Check loading, empty, disabled, error, and success states. Complete this step when each changed interaction has an accessible name and usable feedback, and keyboard users can reach and operate it.
4. Verify the smallest affected interface. Record source findings and observations from any authorized runtime test separately. Browser diagnostics require their own explicit authorization.
5. When `afyx_workflow` is available, send a `ui-review` task with the changed files in `payload.paths`, and `payload.baselineRef` when existing behavior must survive a redesign. Fix `VERIFIED_REGRESSION` and HIGH findings first. Confirm each `HEURISTIC_CANDIDATE` in source before changing it, and report `unresolved`, `omitted`, and incomplete coverage as open questions. For rendered behavior, use the authorized `afyx_browser` action `inspectUi`. Neither result is a WCAG conformance claim.
