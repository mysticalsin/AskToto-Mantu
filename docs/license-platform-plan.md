# Licensing

The self-hosted license service, the Settings license section, and the 12-hour
phone-home timer are removed. Operator seat licences stay. The desktop client in
`src/main/license.ts` stays for the frozen onboarding scene.

MQA-068: `LICENSE_ENFORCEMENT` is false in `App.tsx`. A setting does not turn the
gate on. Do not advertise activation, seats, or revocation as installed-app controls.

Do not flip `LICENSE_ENFORCEMENT` alone. That would block the app with no
activation form. A later change has to restore the form and re-verify the gate.
