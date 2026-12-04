# Open-source agent feature plan

This document records the feature patterns being evaluated for Local Grokbot. It is an implementation plan, not a claim that upstream code has been copied or that every feature is already available.

## Upstream projects and license notes

- **[Rakazo](https://github.com/elie222/rakazo)** — Apache-2.0. Useful product patterns: persistent teammate identity, per-Bot computers, private/shared computer modes, routines, group work, approvals, pages, integrations, and model choice.
- **[Hermes Agent](https://github.com/NousResearch/hermes-agent)** — MIT. Useful patterns: reusable skills, learning loop, searchable session history, scheduled jobs, provider switching, terminal backends, and isolated subagents.
- **[OpenClaw](https://github.com/openclaw/openclaw)** — MIT. Useful patterns: gateway architecture, channel adapters, tool/plugin boundaries, persistent local state, and device-aware operation.

Do not copy source files wholesale. Prefer independently implementing compatible behavior. If code is ever adapted, preserve its copyright and license notices, document provenance, and review dependencies and transitive licenses before merging.

## Existing capabilities verified in this branch

| Capability | Current implementation | Important limitation |
|---|---|---|
| Multiple persistent Bots | Bot records, per-Bot conversation/history and settings | No claim of full upstream parity |
| Long-term memory | server/src/agent/memory.ts | Memory consolidation quality needs tests |
| Delegation | agent/tools.ts, agent/subagents.ts | Subagents are capped and need robust cancellation/lifecycle UX |
| Group chats | agent/rooms.ts | Reply fan-out is intentionally limited to avoid noise |
| Routines and event triggers | routines.ts, triggers.ts | Verify persistence/retry behavior under restart |
| Model providers | model-providers.ts | API use may incur provider charges/quotas |
| Local WSL browser/desktop | local-desktop.ts, local screen routes | The viewer/control path has not been validated on the user's PC |
| One-shot alarms/timers | alarms.ts | Delivered by the app while it is running; not a firmware alarm |
| Windows updater | scripts/update-windows.ps1 | Must continue preserving user data and be tested on Windows |

## VMware status — experimental bootstrap only

**P0 architecture requirement:** VMware (or another reviewed backend) must provision one independent VM per Bot. The current single shared Debian VM helper is only a bootstrap experiment and must not be treated as satisfying the product requirement. Evaluate whether a host hypervisor manager can safely create, isolate, persist, monitor, and destroy one VM per Bot on supported Windows editions; compare alternatives before committing to the backend.

The current VMware path consists of:
- scripts/create-vmware-bot-host.ps1: creates and opens a shared Debian VM installer.
- scripts/manage-vmware-bot-host.ps1: starts, gracefully stops, restarts, reports status, and snapshots that VM.
- docs/VMWARE_BOT_HOST.md: setup requirements and known limitations.

**Not implemented yet:** guest bootstrap over a secure channel, per-Bot Linux user provisioning in VMware, isolated persistent Chromium profiles, guest command transport, screen streaming/control relay, app UI selection between WSL2 and VMware, and automated end-to-end viewer tests. WSL2 remains the active backend until these pieces pass integration tests.

## Recommended implementation order

1. **Per-Bot VM runtime foundation (P0):** provision one independent VM per Bot, with its own OS instance, persistent virtual disk, unprivileged OS identity, files, installed tools, browser profile, resource limits, and start/stop/restart/recovery lifecycle. Add secure guest provisioning, guest command transport, and an authenticated viewer/control relay for each VM. Separate users or desktop sessions inside one shared VM do not satisfy this requirement.
2. **Computer reliability:** reconnect/backoff, explicit connection states, health checks, screenshot/control smoke tests, and regression tests for the current WSL2 path.
3. **Skills and learning:** versioned reusable skills with provenance, user review, safe execution boundaries, and retrieval by task; never silently promote untrusted instructions into permanent skills.
4. **Memory and history:** searchable conversation history, memory inspection/editing, consolidation tests, and clear separation between Bot-specific and shared memory.
5. **Agent orchestration:** task queue, cancellation, budgets, progress reporting, bounded parallel subagents, and coordinator summaries.
6. **Routines and notifications:** cron/time-zone handling, event/webhook triggers, retry/outbox, run history, pause/resume, and quiet hours.
7. **Integrations and gateway:** MCP/OpenAPI connectors and optional chat-channel adapters, each with explicit scopes, encrypted credentials, audit logs, and approval policies.
8. **Pages and voice:** generated dashboards/documents and optional voice features after core runtime stability.

## Acceptance criteria before calling VMware ready

- Fresh Windows install can create and boot the VM without overwriting existing VM data.
- Guest provisioning is repeatable and does not put passwords in command-line arguments, logs, source control, or browser code.
- Each Bot maps to a separate VM with its own OS instance and persistent virtual disk, filesystem, browser profile, and desktop state; separate accounts or sessions inside a shared VM are insufficient.
- Browser and shell actions are scoped to the requesting user's Bot.
- Screen ports bind only to loopback and are relayed through authenticated server routes.
- Viewer can connect, recover from a guest restart, take a screenshot, and perform a harmless click/type smoke test.
- WSL2 remains available as a fallback and existing Bot data survives updates.
- Windows CI syntax checks and server/web typecheck/build pass; physical Windows/VM tests are reported separately.
