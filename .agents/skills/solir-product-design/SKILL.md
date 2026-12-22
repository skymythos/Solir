---
name: solir-product-design
description: Design or revise Solir journeys, navigation, controls, visual language, copy, motion and desktop experience. Use for every feature preview, GIF, comparison and UI decision.
---

# Product design

Read [the workflow](../../../docs/workflow.md) and [design system](../../../docs/design-system.md). Keep the existing task ID through review and delivery. Pair the first user journey with [technical design](../../../docs/workflow.md#technical-design-before-task-breakdown). Verify feasibility, ownership and failure behavior before polishing alternatives or assigning work.

## Start from the running product

Follow [preview the current page](../../../docs/workflow.md#preview-the-current-page) before making any Solir visual, including a quick comparison. Find the current entry, actual component owner, styles and surrounding layout. Record a full baseline before editing. Use the same build path and data for every option. A previous demo, a screenshot, an external reference and a style board are reference material only. Do not draw a second shell, edit generated HTML, inject replacement DOM or recreate working controls in a capture script.

For a sidebar change enter the real workspace, follow SidebarContent into SidebarNavigation and exercise the footer alongside the existing composer. Compare dimensions, focus, scroll and the draft before and after. Mock only unavailable service data at the existing development boundary and disclose it. If the page is unavailable, fix its launch path or report the missing evidence. Never substitute an invented preview.

1. Walk the actual entry and return paths with realistic data. Identify what the user is doing, the decision they face, the result and non-goals. Mark assumptions and unavailable evidence. Compare two relevant products or established patterns at that same moment. Record a concrete adoption or rejection for each.
2. Present the logic in chat before building. Show the actual preceding page, exact control, pending state, choice, commit, visible result and return. Include a wrong click, cancellation, interrupted work and retry. Give alternate entry points distinct journeys. Separate the proposed behavior from the current surface. Use the interaction-state skill for contested actions.
3. For a new surface or a new visual direction review a style board, keyframe, tokens and prohibited treatments first. Bind the selected preset to the journey. Reuse established product tokens otherwise. Show the current page first, then the candidate at the same viewport. Label the build surface, fixtures and untested states. Keep annotations outside the UI.
4. Prefer Lucide for familiar utilities, recognizable runtime marks and real resource names. Keep model names plain. Preserve explicit consequences and destinations on grants, deletion and merges. Read the most consequential sentence together with both actions. Check icon recognition without labels, accessible names, keyboard focus, IME, contrast and keyboard-only recovery. Keep historic failures distinct from the current decision.
5. Inspect at actual size in narrow split, full and detached windows, both themes and relevant DPI. Try long names, stream updates while reading older messages, an empty project and unavailable tools. Record input owner, interruption and reduced motion. Use a real-time GIF when timing matters. Motion never commits a business action.
6. Remove one proposed element and repeat the same task. Compare actions, errors, recoverability and comprehension. Record the specific flaw removed, second observation, remaining tradeoff and open issues. Resolve weak options yourself. Recommend one design and ask only about material unresolved decisions. Never manufacture approval or ask the user to perform QA.

Use the record commands in the workflow. A review digest binds content, not identity. Check the user's original decision and stay within its scope. Capture real evidence with [verify-solir](../verify-solir/SKILL.md).
