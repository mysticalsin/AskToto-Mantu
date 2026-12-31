# Documentation

Start with the row that fits you. Records of a deployment, approvals and private history stay outside this repository. Each
page describes the version it is in, not a hosted state or a release approval.

## I use Métis
- [Quick start](QUICK-START.md), [Prise en main](QUICK-START.fr.md)
- [Install](INSTALL.md)
- [Privacy policy](PRIVACY-POLICY.md), [terms of service](TERMS-OF-SERVICE.md)

## I run it for a company
- [Administrator guide](ADMIN-GUIDE.md) and [policy keys](POLICY-KEYS.md)
- [Deploy on Windows](ENTERPRISE-DEPLOY-WINDOWS.md), [Métis on Windows](WINDOWS.md), [worksheet for a deployment](MANTU-IT-REQUEST.md)
- [Enterprise readiness](ENTERPRISE-READINESS.md): what is checked, how, the last results, and what is not checked
- [Security overview](SECURITY-OVERVIEW.md), [threat model](security/THREAT-MODEL.md), [contacted hosts](NETWORK-EGRESS.md), [audit log](AUDIT-LOG.md)
- [What Métis uses Cloudflare for](CLOUDFLARE.md)
- [Compliance records](compliance/README.md): data flow, impact assessment, recording policy, AI Act checklist
- Runbooks: [update](runbooks/update.md), [diagnostics](runbooks/diagnostics.md), [operations](runbooks/operations.md),
  [disaster recovery](runbooks/disaster-recovery.md), [Microsoft 365 through MCP](runbooks/custom-mcp-m365-admin.md)
- The Operator dashboard: [set up](runbooks/operator-setup.md), [staging](runbooks/staging.md)

## I change the code
- [Development](DEVELOPMENT.md) and the rules in [AGENTS.md](../AGENTS.md)
- [Architecture](asktoto-architecture.md), [where things live](PLATFORM-MAP.md), [invariants and their proofs](INVARIANTS-AND-PROOFS.md)
- [Which AI model answers](PROVIDER-ROUTING-POLICY.md), [which speech model a computer gets](design/SPEECH-MODEL-CHOICE.md), [speech quality](asr/QUALITY.md)
- [QA runbook](runbooks/qa.md), [defect ledger](qa/BUG-LEDGER.md), [quality scorecard](qa/QUALITY-SCORECARD.md)
- Design notes, one for each part of the screen or decision: [`design/`](design/). Newest:
  [ticks, imports, deletes and corrections](design/results-that-stay.md), [forget a person](design/forget-person-result.md),
  [thousands of meetings](design/many-meetings.md), [listening reminder](design/listening-reminder.md),
  [summary and last question](design/SUMMARY-AND-LAST-QUESTION.md), [a window that died](design/WINDOW-CRASH-RECOVERY.md),
  [guesses shown as guesses](design/labels-of-certainty.md), [the question after updating a Mac](design/earlier-mac-key.md)

## I release it
- [Release build](ENTERPRISE_RELEASE.md), [signing](SIGNING.md), [Mac build](MAC-BUILD-RUNBOOK.md)
- Release notes: [2.22.0 (unsigned lean)](RELEASE-NOTES-2.22.md), [2.12](RELEASE-NOTES-2.12.md) with its
  [list of capabilities](release-2.12/dispositions.json)
- [Decision: Teams auto-join](decisions/D-18-teams-auto-join.md), [licence platform plan](license-platform-plan.md)
