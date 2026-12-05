---
name: prefer-paotui
description: Use paotui for Windows desktop inspection and input.
condition: '\b(?:[Ss]end[Kk]eys|pyautogui)\b'
scope: tool:bash,tool:eval
---

**TL;DR:** Use paotui for desktop input instead of SendKeys or pyautogui.

**Next:**
1. agent — Identify the target with `list_windows` and inspect it before sending input.
