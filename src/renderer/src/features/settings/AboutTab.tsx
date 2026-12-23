import { CircleCheck, Sparkles } from 'lucide-react'
import { DEFAULT_FEEDBACK_EMAIL_CSV, parseFeedbackRecipients } from '@shared/feedback-recipients'
import appPackage from '../../../../../package.json'
import { MantuLogo } from '../../components/MantuLogo'
import { MetisMark } from '../../components/MetisMark'
import { Section } from '../../ui/Section'
import { ReporterForm, useReporterOpen } from '../feedback/ReporterForm'
import { DiagnosticsSection } from './DiagnosticsSection'
import { UpdatesSection } from './SupportBundleSection'

declare const __METIS_FEEDBACK_EMAIL__: string

/** Blank defaults to canonical Mantu support recipients; malformed non-empty input yields no address. */
export function feedbackAddress(raw: unknown): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (!trimmed) return DEFAULT_FEEDBACK_EMAIL_CSV
  if (typeof raw === 'string' && /[\r\n]/.test(raw)) return ''
  return parseFeedbackRecipients(trimmed).join(',')
}

export const METIS_FEEDBACK_EMAIL = feedbackAddress(
  typeof __METIS_FEEDBACK_EMAIL__ === 'string' ? __METIS_FEEDBACK_EMAIL__ : ''
)

export const FEEDBACK_ADDRESS_STATUS = 'No feedback address in this build.'

const FOOTER_LINK_CLASS = 'no-drag focus-ring transition-colors hover:text-[color:var(--cl-foreground)]'

/** Support mailto when this build has an address, otherwise one status. Not a form. */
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
      <a href={`mailto:${email}`} target="_blank" rel="noopener noreferrer" className={FOOTER_LINK_CLASS}>
        Support
      </a>
    </>
  )
}

/**
 * Why the app is named Métis. Shared facts match the onboarding name definition.
 * The Hesiod sentence and the quiet-adviser close are the About text only.
 */
export const WHY_METIS_COPY =
  'In Greek mythology, Métis is the Titaness of wisdom and deep counsel, ' +
  'an Oceanid, daughter of Oceanus and Tethys. ' +
  'Her name means "wise counsel" or "cunning intelligence": ' +
  'the practical kind of wisdom that finds the right move in the moment. ' +
  "She was Zeus's first wife and the mother of Athena. " +
  "In Hesiod's telling, Zeus swallowed her, " +
  'and from then on she counselled him from within. ' +
  'That is the idea behind this app: ' +
  'a quiet adviser at your side in every meeting, ' +
  'listening with you, remembering what matters, and ' +
  'bringing the right context and words when you need them.'

/** Settings → About: the update check, diagnostics, the story, the thanks and the version footer. */
export function AboutTab({ onOpenReport }: { onOpenReport?: () => void } = {}): JSX.Element {
  const [reportKind, setReportKind] = useReporterOpen(!onOpenReport)
  return (
    // Everything in About is centered: the story, the thanks, and the footer.
    <div className="flex flex-col gap-6 text-center">
      {/* Microsoft sign-in is in Calendar, the license is in Profile, and permissions + usage
                    moved to Privacy. About is the story — plus the update check, which lives here so
                    every build (including ones that can't auto-install) can still discover a release. */}
      <UpdatesSection />
      <DiagnosticsSection />
      <div className="flex flex-col items-stretch gap-3 text-left">
        <button
          type="button"
          onClick={() => (onOpenReport ? onOpenReport() : setReportKind('bug'))}
          className="no-drag focus-ring self-center rounded-[10px] px-3 py-2 text-[13px] font-medium"
        >
          Report a problem or suggest a feature
        </button>
        {!onOpenReport && reportKind && <ReporterForm initialKind={reportKind} onCancel={() => setReportKind(null)} />}
      </div>
      <Section title="Why “Métis”" icon={Sparkles}>
        <div className="mx-auto flex max-w-[460px] flex-col items-center gap-3 px-2 py-1 text-center">
          <MetisMark size={76} />
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[color:var(--color-accent-text)]">
            Μῆτις · Greek Mythology
          </span>
          <div className="h-px w-10 bg-[var(--cl-border)]" aria-hidden="true" />
          <p className="text-[13px] leading-relaxed text-[color:var(--cl-muted-foreground)] max-w-[460px]">
            {WHY_METIS_COPY}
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
            className="no-drag font-medium text-[color:var(--color-accent-text)] transition-colors hover:underline"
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
            className="no-drag font-medium text-[color:var(--color-accent-text)] transition-colors hover:underline"
          >
            Benjamin Richard
          </a>{' '}
          and{' '}
          <a
            href="https://www.linkedin.com/in/yanezsondagur/"
            target="_blank"
            rel="noopener noreferrer"
            className="no-drag font-medium text-[color:var(--color-accent-text)] transition-colors hover:underline"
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
            className="no-drag font-medium text-[color:var(--color-accent-text)] transition-colors hover:underline"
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
            href="https://www.mantu.com/legal/terms-of-use"
            target="_blank"
            rel="noopener noreferrer"
            className={FOOTER_LINK_CLASS}
          >
            Terms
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
