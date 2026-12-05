---
name: takeover-proof
description: Verify the target before input that takes over the desktop.
condition: '^\s*\{[\s\S]*"(?:target|ref|takeover)"\s*:|\bmcp__paotui__?(?:click|element_click|element_press|press_keys|type_text)\b'
scope: tool:mcp__paotui_click,tool:mcp__paotui_element_click,tool:mcp__paotui_element_press,tool:mcp__paotui_press_keys,tool:mcp__paotui_type_text,tool:bash,tool:eval
---

**TL;DR:** Before taking over input, identify the intended window and verify that its current state supports the action.

**Next:**
1. agent — Read the window and target again if the evidence is stale.
2. agent — Verify the result after input before reporting success.
