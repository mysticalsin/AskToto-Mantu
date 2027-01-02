# Supply-chain hardening (M2-0049)

Actions are pinned by commit SHA, workflows declare least-privilege `permissions:`, gitleaks scans `docs/**.md`,
Dependabot covers npm and actions weekly, and CODEOWNERS is in place. Two follow-ups need a repository admin
and cannot be done from a pull request. Each is recorded on its own line below.

Done: `main` has a branch rule that requires a pull request and the checks Quality ubuntu, Quality windows and Security & supply chain.

LEAD_ACTION: merge in queue order M2-0047 -> 0048 -> 0053 -> 0049 -> 0050 -> 0051 -> 0052 (the queue enforces ticket dependencies)
