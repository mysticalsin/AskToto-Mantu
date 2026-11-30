import { useLayoutEffect, useState } from 'react'
import type { OverlayLayout } from '@shared/overlay-chrome'
import type { OverlayPlacement } from '@shared/overlay-placement'
import { resolveOverlayPresentation } from '@shared/overlay-presentation'
import { OverlayChromePicker } from './OverlayChromePicker'
import { MetisMark } from './MetisMark'
import {
  appearancePreviewEdgeState,
  appearancePreviewInitialPhase,
  appearancePreviewStateKey,
  appearancePreviewShowsBar,
  appearancePreviewShowsHint,
  appearancePreviewShowsIsland,
  ONBOARDING_APPEARANCE_CAPTION,
  ONBOARDING_APPEARANCE_COPY,
  ONBOARDING_APPEARANCE_HEADING,
  ONBOARDING_APPEARANCE_LEAD,
  ONBOARDING_CHROME_PLACEMENT,
  reduceAppearancePreview,
  type AppearancePreviewPhase
} from '../lib/onboarding-appearance'

function AppearanceLivePreview({
  layout,
  placement
}: {
  layout: OverlayLayout
  placement: OverlayPlacement
}): JSX.Element {
  const presentation = resolveOverlayPresentation({ layout, placement })
  const presentationLayout = presentation.layout
  const rightEdgePreview = presentation.surface === 'edge-chat'
  const previewStateKey = appearancePreviewStateKey(presentationLayout, rightEdgePreview)
  const [phase, setPhase] = useState<AppearancePreviewPhase>(() => appearancePreviewInitialPhase(presentationLayout))

  useLayoutEffect(() => {
    setPhase(appearancePreviewInitialPhase(presentationLayout))
  }, [presentationLayout, previewStateKey])

  const send = (event: Parameters<typeof reduceAppearancePreview>[2]): void => {
    setPhase((current) => reduceAppearancePreview(presentationLayout, current, event, placement))
  }

  const showBar = !rightEdgePreview && appearancePreviewShowsBar(phase)
  const showIsland = !rightEdgePreview && appearancePreviewShowsIsland(presentationLayout, phase)
  const showHint = !rightEdgePreview && appearancePreviewShowsHint(presentationLayout, phase)
  const edgeState = appearancePreviewEdgeState(presentationLayout, phase)
  const placementLabel = placement === 'right-edge' ? 'right edge' : 'top'
  const hitLabel = rightEdgePreview
    ? `Hover the right edge ${presentationLayout === 'hide' ? 'zone' : 'rail'} to preview ${presentationLayout === 'hide' ? 'Hidden' : 'Island'}`
    : presentationLayout === 'hide'
      ? `Click the ${placementLabel} to open Hidden`
      : presentationLayout === 'island'
        ? 'Hover the pill to open'
        : 'Bar stays on screen'

  return (
    <div
      className={
        'onboard-appearance-preview' +
        (presentationLayout === 'bar' ? ' onboard-appearance-preview--bar' : '') +
        (rightEdgePreview ? ' onboard-appearance-preview--right-edge' : '')
      }
      data-appearance-preview={presentationLayout}
      data-placement-preview={placement}
      data-appearance-phase={phase}
    >
      <div className="onboard-appearance-preview__desktop" aria-hidden="true" />
      {rightEdgePreview ? (
        <>
          {edgeState.showEdgeGlow ? (
            <span data-edge-glow="true" aria-hidden="true" className="onboard-appearance-preview__edge-glow" />
          ) : null}
          {edgeState.showDrawer ? (
            <div
              data-edge-drawer="true"
              aria-hidden="true"
              className={
                'onboard-appearance-preview__edge-drawer' +
                (phase === 'in'
                  ? ' onboard-appearance-preview__edge-drawer--in'
                  : phase === 'out'
                    ? ' onboard-appearance-preview__edge-drawer--out'
                    : '')
              }
              onAnimationEnd={(event) => {
                if (event.target !== event.currentTarget) return
                if (phase === 'in') send('spring-in-end')
                if (phase === 'out') send('spring-out-end')
              }}
            >
              <MetisMark size={14} />
              <span>Command sidecar</span>
            </div>
          ) : null}
          {edgeState.showRail ? (
            <span data-edge-tab="true" aria-hidden="true" className="onboard-appearance-preview__edge-rail" />
          ) : null}
        </>
      ) : null}
      <button
        type="button"
        className="onboard-appearance-preview__hit no-drag"
        aria-label={hitLabel}
        onClick={() => send('click-top')}
        onPointerEnter={() => send('hover-enter')}
        onPointerLeave={() => send('hover-leave')}
        onFocus={() => send('hover-enter')}
        onBlur={() => send('hover-leave')}
      />
      {showHint ? <span className="onboard-appearance-preview__hint" aria-hidden="true" /> : null}
      {showIsland ? (
        <span className="onboard-appearance-preview__island" data-island-square="true" aria-hidden="true" />
      ) : null}
      {showBar ? (
        <div className="onboard-appearance-preview__bar-slot">
          <div
            className={
              'onboard-appearance-preview__bar' +
              (presentationLayout === 'bar' || phase === 'settled'
                ? ' overlay-spring overlay-spring--settled'
                : phase === 'in'
                  ? ' overlay-spring overlay-spring--in'
                  : phase === 'out'
                    ? ' overlay-spring overlay-spring--out'
                    : '')
            }
            onAnimationEnd={(e) => {
              if (e.target !== e.currentTarget) return
              if (phase === 'in') send('spring-in-end')
              if (phase === 'out') send('spring-out-end')
            }}
          >
            <MetisMark size={14} />
            <span>Métis</span>
          </div>
        </div>
      ) : null}
    </div>
  )
}

export function OnboardingAppearance({
  value,
  locked,
  compact,
  saving = false,
  error = null,
  onChange,
  onContinue
}: {
  value: OverlayLayout
  locked: boolean
  compact?: boolean
  saving?: boolean
  error?: string | null
  onChange: (id: OverlayLayout) => void
  onContinue?: () => void
}): JSX.Element {
  return (
    <div
      className={
        'onboard-appearance flex flex-col items-center gap-5' + (compact ? ' onboard-appearance--compact' : '')
      }
      data-onboard-appearance-step="appearance"
      data-onboard-chrome={ONBOARDING_CHROME_PLACEMENT}
    >
      <AppearanceLivePreview layout={value} placement={ONBOARDING_CHROME_PLACEMENT} />
      <p className="onboard-appearance-preview-caption" data-placement-caption={ONBOARDING_CHROME_PLACEMENT}>
        {ONBOARDING_APPEARANCE_CAPTION}
      </p>
      <div className="onboard-act4-heading flex flex-col items-center gap-2">
        <h2 className="onboard-act4-title">{ONBOARDING_APPEARANCE_HEADING}</h2>
        <p className="onboard-act4-lead">{ONBOARDING_APPEARANCE_LEAD}</p>
      </div>
      <div className="onboard-chrome-choices">
        <OverlayChromePicker
          value={value}
          placement={ONBOARDING_CHROME_PLACEMENT}
          locked={locked || saving}
          copy={ONBOARDING_APPEARANCE_COPY}
          onChange={onChange}
        />
      </div>
      {saving ? (
        <p aria-live="polite" className="m-0 text-center text-[11px] text-white/70">
          Saving your appearance…
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="m-0 text-center text-[11px] text-[color:var(--color-onboard-error)]">
          {error}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="m-0 text-center text-[11px] text-[color:var(--color-onboard-error)]">
          {error}
        </p>
      ) : null}
      {onContinue ? (
        <button
          type="button"
          onClick={onContinue}
          disabled={saving}
          className="onboard-cta no-drag focus-ring disabled:opacity-60"
        >
          {saving ? 'Saving…' : 'Continue'}
        </button>
      ) : null}
    </div>
  )
}
