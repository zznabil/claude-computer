---
name: screenshots-last
description: Use a screenshot only when accessibility lacks the needed detail.
condition: '"target"\s*:'
scope: tool:mcp__paotui_screenshot,tool:mcp__paotui_observe
---

**TL;DR:** Prefer an accessibility read unless the task needs information available only in pixels.

**Next:**
1. agent — Read `ax_tree` or `ax_find` first, then use a low-detail screenshot for any missing visual information.
