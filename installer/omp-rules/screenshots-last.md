---
name: screenshots-last
description: Use a screenshot only when accessibility lacks the needed detail.
condition: '^\s*\{[\s\S]*"target"\s*:|\bmcp__paotui__?(?:screenshot|observe)\b'
scope: tool:mcp__paotui_screenshot,tool:mcp__paotui_observe,tool:bash,tool:eval
---

**TL;DR:** Prefer an accessibility read unless the task needs information available only in pixels.

**Next:**
1. agent — Read `ax_tree` or `ax_find` first, then use a low-detail screenshot for any missing visual information.
