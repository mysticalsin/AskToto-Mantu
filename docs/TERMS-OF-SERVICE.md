# Métis Terms of Service Summary

Official corporate terms: https://www.mantu.com/legal/terms-of-use

## Scope & Authorized Use
- Métis is enterprise desktop software distributed by Mantu for authorized employees and permitted pilot users.
- Enterprise deployments enforce authentication via Microsoft Entra ID single sign-on (domain-restricted via `METIS_SSO_ALLOWED_DOMAIN`) and optional IT-managed policies (`managed-config.json`).

## Recording & Compliance Responsibilities
- Users must comply with local recording consent laws and organizational policies before recording or transcribing meetings.
- Confidential meetings flagged in Métis are excluded from shared knowledge-graph publishing.
- Organization administrators may manage allowed AI providers, egress domains, auto-update behavior, and Operator fleet reporting via machine-level managed configuration.

## Software Integrity & Support
- Production macOS installers are Developer ID signed and Apple notarized; Windows installers are Authenticode signed with RFC3161 timestamps and packaged with Electron fuses enabled.
- Open-source attributions are shipped with every build in `THIRD_PARTY_NOTICES.md`.
