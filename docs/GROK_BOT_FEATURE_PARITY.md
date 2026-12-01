# Grok Bot feature parity audit

This is an implementation audit of the public Grok Bot guides, mapped to this independent local project. It is not an affiliation or claim of exact product parity. Feature availability depends on local hardware, installed providers, and connected accounts.

## Available in the local Windows profile

| Capability | Local status | Notes |
| --- | --- | --- |
| Chat with named Bots | Available | Ollama-backed; each Bot keeps its own conversation. |
| Bot roles, instructions, appearance, and effort | Available | Uses the existing Bot profile/settings model. |
| Durable memory and recall | Available | Stored in the local SQLite database. |
| Multiple Bots, groups, handoffs, and subagents | Available | Runs on the local model; quality and speed depend on the PC/model. |
| Scheduled routines | Available | Cron schedules run while the local app/server is running. |
| Proactive check-ins | Available | Primary Bot only; scheduled locally. |
| App-event routines | Provider-dependent | Existing Composio trigger integration; needs a Composio key and connected app. |
| Web search | Available with internet | DuckDuckGo HTML search; not offline. |
| Local Chrome browsing and page reading | Available | Each Bot gets a separate persistent Chrome profile; actions that change pages require approval. |
| Local deliverable saving | Available | Per-Bot folder under LOCALAPPDATA/LocalGrokbot/files. |
| Offline composer dictation | Available | Local Whisper model. |
| One-shot alarms and timers | Added in this branch | Persistent SQLite reminders delivered in the owning Bot's chat. Timers are limited to 24 hours; alarms must be within 24 hours. They are software notifications, not guaranteed audible Windows alarms. |
| Starter skill packs | Added in this branch | Deep Research, Coding Partner and PC Helper templates can be added to any Bot and then customized. |
| Bot data export | Added in this branch | Download a JSON backup containing the Bot profile, all retained transcript rows, memories, skills, routines and tasks. API keys and login secrets are excluded. |
| Runtime diagnostics | Added in this branch | Settings checks local database integrity, Ollama reachability and model presence, plus whether optional Composio and Orgo services are configured. |
| Cloud model quick switcher | Added in this branch | Settings can switch between Ollama, xAI, Gemini, OpenRouter and DeepSeek. Cloud API keys are encrypted at rest using the server session secret; each provider requires its own key. |
| Full per-Bot Linux desktop | Added in this branch | Each Bot gets a separate persistent Linux user/home, XFCE graphical desktop, Chromium profile, files, and VNC screen. The viewer supports watch/take-control; Bot tools can screenshot and operate its mouse/keyboard. Sessions share one WSL2 distro/kernel, so this is not VM-grade isolation. |
| Calendar connection shortcut | Added in this branch | Opens the connected-app picker filtered for calendar services. Google Calendar or Outlook access requires Composio and an authorized account; Bots can then use the connected app tools in chat. This does not pair the phone itself. |
| Pause, resume, run, and delete scheduled routines | Available | Existing routine controls and chat tools. |
| Tasks and approvals | Available | Existing task tracking and approval cards. |

## Existing features that are not fully local yet

| Capability | Current limitation |
| --- | --- |
| Independent virtual machine per Bot | Not implemented. The current Windows runtime provides a real separate Linux graphical session and user account per Bot inside one WSL2 Debian distro. The Bot home folders and processes are separated by Linux permissions, but sessions share a kernel and are not a strong security boundary. |
| Realtime voice chat and voice memos | Current local profile supports composer dictation only; realtime voice still depends on xAI services. |
| Connected apps and app actions | Requires Composio and the relevant third-party account connection. |
| App-event triggers | Requires Composio; unavailable in an offline-only install. |
| Image/video generation | No local generation pipeline is included in this milestone. |
| Mobile phone integration (alarms, timers, calendar, contacts, location, reminders, smart-home controls) | The desktop Windows app cannot directly control a user's phone or its native apps. |
| Native Windows alarm sound / notifications while app is closed | The new alarm feature posts a reminder in the Bot chat while the local server is running. It does not install a Windows service or guarantee an audible alarm. |
| Cloud computer persistence while the PC is off | Local work runs on the user's PC; the PC must be awake and the app running. |
| Secure credential vault and masked secret handoff | Not implemented as a local Windows vault in this branch. |
| Purchase/order cards, checkout, hotel booking, and payment workflows | Not included in the local profile. |
| Phone calls, Slack/X Chat, native mobile shortcuts, and mobile share-sheet integration | Require external platforms and/or native apps not included in this desktop build. |
| Team/enterprise admin, managed devices, policy enforcement, and organization deployment | Not part of this single-user local Windows milestone. |
| Teach-by-demonstration workflow recording | Not implemented in this local profile. |
| Search across all prior chats, files, Bots, and routines | The app has conversation history and per-Bot Library-style files, but not the full unified Grok Bot search experience. |

## Design constraints and important differences

- Local routines, check-ins, alarms, and timers cannot run while Windows is powered off or the local server is stopped. Missed alarms are delivered after the server starts again.
- The per-Bot Linux desktops are separate graphical sessions and Linux users inside one WSL2 installation, not independent virtual machines. This is lighter, but weaker isolation than one VM per Bot. The installer disables Windows-drive automount and Windows executable interop inside this distro.
- A local Ollama model is not the Grok model. It may be slower, less capable, and may not support every tool-call pattern.
- Web search and connected services still send requests to their respective providers; local mode does not mean every feature is offline.

## Public documentation reviewed

- [Message and collaborate](https://docs.grok.com/grok-bot/chat-and-collaboration)
- [Files and results](https://docs.grok.com/grok-bot/files-and-results)
- [Use the computer and apps](https://docs.grok.com/grok-bot/computer-and-apps)
- [Create and manage Bots](https://docs.grok.com/grok-bot/bots)
- [Skills and routines](https://docs.grok.com/grok-bot/skills-routines-and-automations)
- [When your Bot takes initiative](https://docs.grok.com/grok-bot/initiative)
- [Grok Bot for mobile](https://docs.grok.com/grok-bot/mobile)
- [Routine triggers](https://docs.grok.com/grok-bot/routine-triggers)
- [Settings and notifications](https://docs.grok.com/grok-bot/settings-and-notifications)

Last reviewed: December 1, 2026.
