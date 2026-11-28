import { CircleCheck, Sparkles } from 'lucide-react'
import appPackage from '../../../../../package.json'
import { MantuLogo } from '../../components/MantuLogo'
import { MetisMark } from '../../components/MetisMark'
import { Section } from '../../ui/Section'
import { DiagnosticsSection } from './DiagnosticsSection'
import { UpdatesSection } from './SupportBundleSection'

declare const __METIS_FEEDBACK_EMAIL__: string

/** Blank and non-strings are no address. The build constant and the footer share this rule. */
export function feedbackAddress(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : ''
}

export const METIS_FEEDBACK_EMAIL = feedbackAddress(
  typeof __METIS_FEEDBACK_EMAIL__ === 'string' ? __METIS_FEEDBACK_EMAIL__ : ''
)

export const FEEDBACK_ADDRESS_STATUS = 'No feedback address in this build.'

const FOOTER_LINK_CLASS = 'no-drag focus-ring transition-colors hover:text-[color:var(--cl-foreground)]'

/** Mailto links when this build has an address, otherwise one status. Not a form. */
export function AboutFooterLinks({ address }: { address: string }): JSX.Element {
  const email = feedbackAddress(address)
  if (!email) {
    return (
      <>
        <span aria-hidden>·</span>
        <span role="status">{FEEDBACK_ADDRESS_STATUS}</span>
      </>
    )
  }
  return (
    <>
      <span aria-hidden>·</span>
      <a href={`mailto:${email}`} className={FOOTER_LINK_CLASS}>
        Support
      </a>
      <span aria-hidden>·</span>
      <a href={`mailto:${email}?subject=M%C3%A9tis%20feedback`} className={FOOTER_LINK_CLASS}>
        Send feedback
      </a>
    </>
  )
}

/** Settings → About: the update check, diagnostics, the story, the thanks and the version footer. */
export function AboutTab(): JSX.Element {
  return (
    // Everything in About is centered: the story, the thanks, and the footer.
    <div className="flex flex-col gap-6 text-center">
      {/* Microsoft sign-in is in Calendar, the license is in Profile, and permissions + usage
                    moved to Privacy. About is the story — plus the update check, which lives here so
                    every build (including ones that can't auto-install) can still discover a release. */}
      <UpdatesSection />
      <DiagnosticsSection />
      <Section title="Why “Métis”" icon={Sparkles}>
        <div className="flex flex-col items-center gap-2 pb-1 text-center">
          <MetisMark size={76} />
          <p className="text-[13px] leading-relaxed text-[color:var(--cl-muted-foreground)]">
            Métis is named for wise timing, and it listens with you so the right words are within reach.
          </p>
        </div>
      </Section>
      <Section title="Thanks" icon={CircleCheck}>
        <p className="text-[12px] leading-relaxed text-[color:var(--cl-muted-foreground)]">
          To{' '}
          <a
            href="https://www.linkedin.com/in/marc-bisiou-1a79ba78/"
            target="_blank"
            rel="noopener noreferrer"
            className="no-drag font-medium text-[color:var(--cl-primary)] transition-colors hover:underline"
          >
            Marc Bisiou
          </a>
          , patient zero: the first to test every build, and generous with the feedback and support that shaped this
          app.
        </p>
        <p className="mt-2.5 text-[12px] leading-relaxed text-[color:var(--cl-muted-foreground)]">
          And to{' '}
          <a
            href="https://www.linkedin.com/in/berichard/"
            target="_blank"
            rel="noopener noreferrer"
            className="no-drag font-medium text-[color:var(--cl-primary)] transition-colors hover:underline"
          >
            Benjamin Richard
          </a>{' '}
          and{' '}
          <a
            href="https://www.linkedin.com/in/yanezsondagur/"
            target="_blank"
            rel="noopener noreferrer"
            className="no-drag font-medium text-[color:var(--cl-primary)] transition-colors hover:underline"
          >
            Yanez Sondagur
          </a>
          , for the support and belief that made this possible.
        </p>
        <p className="mt-2.5 text-[12px] leading-relaxed text-[color:var(--cl-muted-foreground)]">
          By{' '}
          <a
            href="https://www.linkedin.com/in/tonywalteur/"
            target="_blank"
            rel="noopener noreferrer"
            className="no-drag font-medium text-[color:var(--cl-primary)] transition-colors hover:underline"
          >
            Tony Walteur
          </a>
        </p>
      </Section>
      {/* Model/library license attributions live in THIRD_PARTY_NOTICES.md, shipped in the
                    app's install directory (electron-builder extraFiles) — kept out of the UI on
                    purpose (the owner, 2026-07-05). */}
      <div className="flex flex-col items-center gap-2.5 pb-2 pt-4">
        <MantuLogo size={190} />
        <div className="text-[13px] font-semibold text-[color:var(--cl-foreground)]">
          Métis {appPackage.version} · Mantu
        </div>
        <div className="flex items-center gap-2 text-[11px] text-[color:var(--cl-muted-foreground)]">
          <a
            href="https://www.mantu.com/legal/privacy-policy"
            target="_blank"
            rel="noopener noreferrer"
            className={FOOTER_LINK_CLASS}
          >
            Privacy
          </a>
          <span aria-hidden>·</span>
          <a
            href="https://www.mantu.com/legal/data-handling"
            target="_blank"
            rel="noopener noreferrer"
            className={FOOTER_LINK_CLASS}
          >
            Data handling
          </a>
          <AboutFooterLinks address={METIS_FEEDBACK_EMAIL} />
        </div>
        <div className="text-[11px] text-[color:var(--cl-muted-foreground)]">Built at Mantu</div>
      </div>
    </div>
  )
}
