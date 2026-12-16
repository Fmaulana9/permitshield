# PermitShield — Privacy Policy

*Last updated: 16 December 2026*
*Applies to: PermitShield, a Jira app built on Atlassian Forge
(Codegeist 2026 entry).*

## Summary

PermitShield does not collect personal data for its developer, does not
send your data to the developer or to any third party, and has no external
backend. Everything the app stores stays inside your own Atlassian site.

## What data the app stores, and where

PermitShield stores the work-permit data that users enter into the app —
for example equipment names, areas, work types, planned time windows,
energy-isolation checklists, gas-test status, and permit status — together
with the requester/approver identifiers needed to enforce the
"no self-approval" rule.

This data is stored in **Atlassian Forge Key-Value Storage (KVS)**, scoped
to your installation of the app, inside Atlassian's infrastructure. It is
not copied to, or accessible from, any server operated by the developer.

The one-click **seed demo plant** feature creates sample permit data in
that same per-installation storage. It can be cleared from inside the app.

## What data the app does not collect

- No personal data is collected by, transmitted to, or accessible to the
  developer.
- No analytics, tracking, advertising, or telemetry of any kind.
- No cookies set by the developer (the app runs inside Jira under
  Atlassian's own platform).
- No data is sold, shared, or disclosed to third parties, because the
  developer never receives it.

## Network access

The app makes **no external network calls (no egress)**. Its Forge
functions read and write only its own per-installation KVS storage within
Atlassian. The Rovo agent and MCP tool surfaces invoke the same in-app
functions; they do not send permit data to the developer.

## Permissions

PermitShield requests only the Forge permissions it needs to run inside
Jira and store its own app data. It does not read your Jira issues,
projects, or user directory beyond what is required for the app's own
screens and the requester/approver check described above.

## Data retention and deletion

- Permit and seed data remains in your site's app storage until you delete
  it in the app or uninstall the app.
- Uninstalling PermitShield removes the app's access to your site. Any
  residual app-storage data is handled under Atlassian's Forge platform
  data-retention behaviour, which is outside the developer's control.
- Because the developer holds no copy of your data, there is no
  developer-side data to request, export, or delete.

## Security

Permit data inherits the access controls of your Atlassian site: only
users who can access the app in your Jira instance can see its data.
PermitShield's conflict checks are deterministic rules evaluated inside
Forge; no AI model receives or decides on your permit data in the
approval path. (If you use the Rovo agent or an MCP client, your question
and the app's response are processed by that Atlassian/AI surface under
its own terms — that processing is not performed by, or visible to, the
developer.)

## Children

PermitShield is a workplace tool for industrial maintenance teams and is
not directed at children.

## Changes to this policy

If this policy changes, the updated version will be published at the same
URL as this page with a new "last updated" date. Material changes will be
noted in the app's release notes.

## Contact

Questions about this policy or the app:

**airdropid999@gmail.com**

---

*PermitShield is a permit-conflict detection aid. It is not a safety
system of record or a permit-to-work certification; see the disclaimer in
the app README.*
