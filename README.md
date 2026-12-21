# PermitShield — Permit-to-Work & Lockout Conflict Guard for Jira

> **Codegeist 2026 (Atlassian hackathon) entry**
> Category: **Apps for Specialized Industries**
> Bonus category: **Best Agents — Rovo** (MCP tools also implemented; see below)

PermitShield is a Jira app built on Atlassian Forge that checks maintenance
**work permits** against each other and against basic permit-to-work rules
*before* work is approved. It flags conflicting permits — for example, hot
work scheduled on the same equipment at the same time as a fuel transfer —
and explains, in plain language, exactly which rule fired and why.

> ⚠️ **Safety disclaimer — read first**
> PermitShield is a **conflict-detection aid only**. It is **not** a safety
> system of record, not a permit-to-work certification, not a lockout/tagout
> (LOTO) device or procedure, and not a substitute for your site's permit
> authority, isolation procedures, gas testing, risk assessments, or
> regulatory compliance process. A permit that PermitShield reports as
> "no conflicts found" is **not** thereby safe to execute. All permits must
> still go through your organisation's full permit-to-work process and be
> approved by a competent, authorised person. The rules shipped in this app
> are illustrative defaults and must be reviewed and adapted by qualified
> safety personnel before any operational use.

---

## Why

Plants, refineries, utilities, mines, shipyards, and large facilities run
permit-to-work systems because the dangerous failures are usually
*combinations*: two jobs that are each fine alone become lethal together —
welding next to a fuel transfer, opening a line that another crew is about
to pressurise, entering a confined space before a gas test, or a supervisor
approving their own permit.

Those conflicts are hard to spot when permits live in spreadsheets, paper
boards, or generic issue trackers that know nothing about equipment,
energy isolations, or incompatible operations. Teams already coordinate
maintenance work in Jira; PermitShield adds the missing domain check
directly inside Jira, at the moment a permit is created and approved,
instead of asking the plant to adopt yet another separate system.

## What it does

A permit in PermitShield records, at minimum:

- **Equipment / asset** the work is on (e.g. `P-101 — Feed Pump`)
- **Area / location** (e.g. `Tank Farm`, `Unit 200`)
- **Work type** (e.g. hot work, fuel transfer, confined-space entry,
  electrical work, line breaking, cold work)
- **Planned window** (start and end time)
- **Energy isolations** applied (e.g. electrical, mechanical, hydraulic,
  pneumatic, process/line, stored energy) — the lockout side of the permit
- **Requester** and **approver**
- **Gas test** status where relevant (confined space, hot work)

Every permit is evaluated by a **deterministic, explainable rules engine**.
Same input, same verdict, every time — and every verdict comes with the
specific reasons, not a score or a black-box judgement. That matters in a
safety-adjacent workflow: an approver must be able to see *why* something
was blocked and what to change.

### Rules

| # | Rule | What it catches | Effect |
|---|------|-----------------|--------|
| R1 | **Same-equipment overlap** | Two active permits whose time windows overlap on the same equipment | Block |
| R2 | **Incompatible simultaneous operations (SIMOPS)** | Work types that must not run at the same time in the same area — e.g. **hot work vs. fuel transfer**, hot work vs. line breaking, confined-space entry vs. adjacent hot work | Block |
| R3 | **Missing energy isolation** | A permit whose work type requires isolations (e.g. electrical/mechanical) that are not recorded as applied | Block |
| R4 | **Self-approval** | Requester and approver are the same person | Block |
| R5 | **Confined space without gas test** | Confined-space entry permit with no recorded gas test | Block |

A permit with any blocking finding **cannot be approved** in PermitShield
until the underlying permit data is fixed (rescheduled, isolated,
reassigned to a different approver, gas test recorded, …) and re-checked.
Each finding names the rule, the conflicting permit or missing item, and
the overlapping window where applicable — so the fix is obvious.

### One-click seed plant (demo data)

Judges and first-time users don't need to invent a plant. **Seed demo
plant** creates a small, realistic sample dataset in one click — a handful
of equipment items, areas, and permits, including an active fuel transfer
— so the conflict checks can be exercised immediately (see the walkthrough
below). Seed data is created inside your own Jira site's app storage and
can be cleared again; it is never sent anywhere else.

### Rovo agent

PermitShield ships a **Rovo agent** so the same checks are available in
natural language, where people already ask questions in Atlassian tools.
For example:

- *"Why is permit HW-1042 blocked?"*
- *"Are there any conflicts on P-101 this afternoon?"*
- *"Which permits are waiting on a gas test?"*

The agent does not improvise safety judgements: it calls the same
deterministic rules engine as the UI and reports its findings verbatim,
with the rule references. The language model is the interface; the rules
are the authority.

### MCP tools

The same actions are also exposed as **MCP (Model Context Protocol)
tools**, so external AI assistants and automation that speak MCP can run
the identical checks:

| Tool | Purpose |
|------|---------|
| `check-permit-safety` | Run the rules engine on one permit and return verdict + reasons |
| `list-blocked-permits` | List every permit currently blocked, with reasons |
| `get-equipment-status` | Status and next-available time for one equipment item |

UI, Rovo agent, and MCP tools all call one shared core, so a permit that
is blocked in the UI is blocked everywhere. There is no side door around
the rules.

## Architecture

```
┌────────────────────────────────────────────────────────────┐
│ Jira (Forge app)                                           │
│                                                            │
│  Forge UI ──────────────┐                                  │
│  (permit board,         │                                  │
│   permit detail,        ▼                                  │
│   findings panel)   ┌───────────────────────────────┐      │
│                     │ Shared core (Forge functions) │      │
│  Rovo agent ───────▶│  • permit model + validation  │      │
│  (natural language) │  • deterministic rules engine │      │
│                     │    R1–R5, explainable findings│      │
│  MCP tools ────────▶│  • seed demo plant            │      │
│  (external agents)  │  • approve gate               │      │
│                     └──────────────┬────────────────┘      │
│                                    ▼                       │
│                     Forge Key-Value Storage (KVS)          │
│                     per-installation, inside Atlassian     │
└────────────────────────────────────────────────────────────┘
```

Design choices, briefly:

- **Forge, not an external server.** Permit data stays inside the
  customer's Atlassian site, in Forge KVS scoped to the installation.
  There is no PermitShield backend, no egress to the developer, and
  nothing to host. (See [PRIVACY.md](./PRIVACY.md).)
- **Deterministic rules, not ML.** Conflict detection must be auditable
  and repeatable. The rules engine is plain, testable code with no model
  in the decision path; AI (Rovo / MCP clients) only presents and invokes
  it.
- **One core, three surfaces.** UI, Rovo, and MCP share the same permit
  model, rules, and approve gate, so behaviour cannot drift between them.
- **Explainable findings.** Every block carries rule ID, the permits or
  items involved, and the overlapping window — the minimum an approver
  needs to act.

## Install (for judges)

**Installation link:** [Install PermitShield in Jira](https://developer.atlassian.com/console/install/b21fface-4cbb-4ac4-bfd2-5e7bc19f74a2?signature=AYABeMo4ma6sJ5A%2BItrbdDeC6P4AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBnnHZgHe5KXYjHlWCfHH6HgAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDE%2F7dDnIn%2F2gyHpiHgIBEIA7q1i%2Fe%2FRbeJ7t3RZGg3CLoCZekRlbRWcB2bzmZy3BJgeRB3XYru43J4k%2BbrmCVoAg%2F52LeOoGRkrMJSgAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFkhNiIdILldKZWq3SYv8XkAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMCH%2B5bBrIOjwfEV35AgEQgDubLP0JMj0shG7Hryk1%2Bh9%2FogfvvmyREtftn1ikUYbZMyYY2k18rhGUZujAQtDOKFLkCYoJRq2IU8KPTgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAfgSfgQz5y%2FG2pseCjyUNZ0AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwB0foTEub36N2FzzYCARCAO1Y24KFwGyKBjWujuK2%2B1%2FlyhqGNx5FEcn7bJ8947wapdmLTBnDNPsplgZM7ck4U%2FqRY1ltXNm0lBvFgAgAAAAAMAAAQAAAAAAAAAAAAAAAAAIRiWSiZCZ26vFvu0Kh19ez%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIesqS3WlNv7Rb5MiDK5VIBr6FmD27GpxEHgl2jopDcxsY7fg9fhwf3yddFlg%2BGV4FJ3gP9ItY0k5lxAk94PlZiQWU%3D&product=jira)

1. Open the installation link above while signed in to the Jira Cloud
   site you want to evaluate on. You need site-admin permission to
   install apps.
2. Approve the requested permissions and complete the install.
3. Open PermitShield in Jira and click **Seed demo plant**.
4. Follow the two-minute walkthrough below.

No separate account, API key, or external service is required. All data
created during evaluation stays in your site's app storage; uninstalling
the app removes its access, and the seed data can be cleared from inside
the app.


## Local development

Prerequisites: Node.js, the Atlassian Forge CLI
(`npm install -g @forge/cli`), and an Atlassian account with a Jira Cloud
development site.

```bash
# 1. Log in to Forge (uses an Atlassian API token)
forge login

# 2. Register the app (first time only; writes the app id into manifest.yml)
forge register

# 3. Install dependencies
npm install

# 4. Deploy to the development environment
forge deploy

# 5. Install onto your Jira site
forge install

# Useful while iterating:
forge tunnel        # live-reload backend functions against your site
forge logs          # inspect function logs
npm test            # run the rules-engine tests
```

For the production installation link used by judges, deploy to the
production environment and enable sharing:

```bash
forge deploy -e production
# then in the Atlassian Developer Console:
#   your app → Distribution → Sharing → enable, copy the installation link
```

## Seed demo walkthrough (about two minutes)

This is the same flow shown in the submission video.

1. **Seed.** Click **Seed demo plant**. A small plant appears: equipment
   such as `P-101 — Feed Pump`, areas such as `Tank Farm`, and several
   permits — including an **active fuel transfer** permit in the Tank
   Farm this afternoon.
2. **Create a conflicting hot-work permit.** Add a hot-work permit on
   `P-101` in the Tank Farm overlapping the fuel transfer window, with
   **no electrical isolation recorded**, and with **yourself as both
   requester and approver**.
3. **Blocked, with three reasons.** PermitShield refuses approval and
   lists three findings:
   - **R1/R2** — overlaps / is incompatible with the active fuel transfer
     (hot work vs. fuel transfer, same equipment/area, overlapping window);
   - **R3** — required energy isolation missing;
   - **R4** — self-approval: requester and approver are the same person.
4. **Fix each finding.** Move the hot-work window to after the fuel
   transfer ends, record the electrical (and mechanical) isolation, and
   assign a different approver. Re-run the check: **no blocking
   findings**.
5. **Approve.** Approval now succeeds — through the same gate that
   blocked it before.
6. **Ask Rovo.** Ask the PermitShield Rovo agent *"Why was the hot-work
   permit blocked, and is P-101 clear this afternoon?"* It answers from
   the same rules engine, citing the same rules.
7. **Call it via MCP.** Invoke `check-permit-safety` from an MCP
   client and get the identical verdict programmatically.

## Honest scope & limitations

- This is a hackathon entry, built for Codegeist 2026. It has **no
  production users and no measured safety outcomes**, and this README
  claims none.
- The rule set (R1–R5) and the SIMOPS incompatibility matrix are
  illustrative defaults, not a complete permit-to-work standard. A real
  deployment would need site-specific rules reviewed by qualified safety
  personnel, integration with the site's isolation/LOTO register and
  gas-test records, and audit logging.
- PermitShield checks the permit data entered into it. It cannot detect
  work that was never permitted, isolations that were recorded but not
  physically applied, or conditions in the field.

## AI-assistance disclosure

PermitShield was built with AI assistance (code generation, documentation,
and the submission video narration). The conflict-detection logic itself
is deterministic, human-reviewed rules code — no AI model decides whether
a permit is blocked. AI is used at the interface layer (Rovo agent, MCP
clients) to invoke and explain those rules.

## Privacy & support

- Privacy policy: [PRIVACY.md](./PRIVACY.md) — in short: no personal data
  is collected by the developer, permit data lives in Forge KVS inside
  your Atlassian site, and the app makes no external network calls.
- Support contact: `airdropid999@gmail.com`

## License

MIT License.

```
MIT License

Copyright (c) 2026 PermitShield contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

*PermitShield is a conflict-detection aid, not a safety system of record.
See the disclaimer at the top of this file.*
