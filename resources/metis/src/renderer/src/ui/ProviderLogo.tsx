import type { AiCliKey } from '@shared/ai-clis'
import type { ProviderId } from '@shared/providers'

export type BrandLogoId = ProviderId | AiCliKey

const PROVIDER_MARK_BG: Partial<Record<BrandLogoId, string>> = {
  anthropic: 'var(--color-provider-anthropic)',
  'claude-cli': 'var(--color-provider-anthropic)',
  openai: 'var(--color-provider-openai)',
  'codex-cli': 'var(--color-provider-openai)',
  nvidia: 'var(--color-provider-nvidia)',
  deepseek: 'var(--color-provider-deepseek)',
  minimax: 'var(--color-provider-minimax)',
  kimi: 'var(--color-provider-kimi)',
  openrouter: 'var(--color-provider-openrouter)',
  groq: 'var(--color-provider-groq)',
  mistral: 'var(--color-provider-mistral)',
  grok: 'var(--color-provider-grok)',
  'grok-cli': 'var(--color-provider-grok)',
  dust: 'var(--color-provider-dust)',
  'dust-cli': 'var(--color-provider-dust)',
  gemini: 'var(--color-provider-gemini)',
  'gemini-cli': 'var(--color-provider-gemini)',
  cloudflare: 'var(--color-provider-cloudflare)',
  'cursor-cli': 'var(--color-provider-custom)',
  custom: 'var(--color-provider-custom)',
  local: 'var(--color-provider-custom)'
}

/**
 * Recognizable monochrome brand mark rendered with `currentColor` (zero hardcoded hex literals).
 * Used inside Settings provider orbs (`ApiKeyOne`, `DustSignInCard`, `FallbackOrderEditor`) and CLI connector rows (`AiConnectConnector`).
 */
export function ProviderLogo({ id, size = 14 }: { id: BrandLogoId; size?: number }): JSX.Element {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    'aria-hidden': true as const,
    'data-provider-logo': id
  }

  switch (id) {
    case 'deepseek':
      // Stylized DeepSeek whale silhouette
      return (
        <svg {...common}>
          <path
            d="M19.8 11.4c-.9-2.8-3.6-4.7-6.7-4.7-2.6 0-4.9 1.4-6.1 3.5-.7-.5-1.7-1.1-2.7-1.1-.4 0-.7.3-.6.7.2 1.1.8 2 1.6 2.6-.7.6-1.2 1.4-1.5 2.4-.1.4.2.7.6.7 1.1 0 2.1-.6 2.9-1.3 1.2 2 3.4 3.2 5.9 3.2 3.8 0 6.8-2.6 6.8-5.2 0-.3 0-.6-.2-.8Z"
            fill="currentColor"
          />
          <circle cx="15.2" cy="11.2" r="1.15" fill="var(--color-provider-deepseek)" />
          <path d="M12.2 4.1c.6.6 1 1.4 1 2.2M14.7 3.6c-.4.7-.5 1.5-.3 2.3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      )

    case 'dust':
    case 'dust-cli':
      // Dust 2x2 geometric modular mark (quarter-circle, pill, circle, rounded square)
      return (
        <svg {...common}>
          <rect x="3.5" y="3.5" width="7.5" height="7.5" rx="2" fill="currentColor" />
          <circle cx="16.75" cy="7.25" r="3.75" fill="currentColor" />
          <path d="M3.5 13h7.5v7.5A7.5 7.5 0 0 1 3.5 13Z" fill="currentColor" />
          <rect x="13" y="13" width="7.5" height="7.5" rx="3.75" fill="currentColor" />
        </svg>
      )

    case 'anthropic':
    case 'claude-cli':
      // Claude 8-ray geometric sunburst mark
      return (
        <svg {...common}>
          <path
            d="M12 2.5v5.2M12 16.3v5.2M2.5 12h5.2M16.3 12h5.2M5.3 5.3l3.7 3.7M15 15l3.7 3.7M18.7 5.3L15 9M9 15l-3.7 3.7"
            stroke="currentColor"
            strokeWidth="2.3"
            strokeLinecap="round"
          />
        </svg>
      )

    case 'openai':
    case 'codex-cli':
      // OpenAI 6-petal interwoven geometric blossom
      return (
        <svg {...common}>
          <path
            d="M12 3.2a3.6 3.6 0 0 1 3.2 2 3.6 3.6 0 0 1 4.6 3.5c0 .7-.2 1.4-.6 2a3.6 3.6 0 0 1-1.4 5.5 3.6 3.6 0 0 1-4.8 3.6 3.6 3.6 0 0 1-4.2 1 3.6 3.6 0 0 1-4.6-3.5c0-.7.2-1.4.6-2a3.6 3.6 0 0 1 1.4-5.5 3.6 3.6 0 0 1 4.8-3.6c.3-.6.6-1 1-1Z"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
          <polygon points="12,8.4 15.1,10.2 15.1,13.8 12,15.6 8.9,13.8 8.9,10.2" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      )

    case 'gemini':
    case 'gemini-cli':
      // Google Gemini 4-point concave sparkle star
      return (
        <svg {...common}>
          <path
            d="M12 2.5c.8 5.2 4.3 8.7 9.5 9.5-5.2.8-8.7 4.3-9.5 9.5-.8-5.2-4.3-8.7-9.5-9.5 5.2-.8 8.7-4.3 9.5-9.5Z"
            fill="currentColor"
          />
        </svg>
      )

    case 'mistral':
      // Mistral 5-row geometric pixel M
      return (
        <svg {...common}>
          <rect x="3" y="4.5" width="3.5" height="3" fill="currentColor" />
          <rect x="17.5" y="4.5" width="3.5" height="3" fill="currentColor" />
          <rect x="3" y="8" width="7" height="3" fill="currentColor" />
          <rect x="14" y="8" width="7" height="3" fill="currentColor" />
          <rect x="3" y="11.5" width="18" height="3" fill="currentColor" />
          <rect x="3" y="15" width="3.5" height="4.5" fill="currentColor" />
          <rect x="10.25" y="15" width="3.5" height="4.5" fill="currentColor" />
          <rect x="17.5" y="15" width="3.5" height="4.5" fill="currentColor" />
        </svg>
      )

    case 'grok':
    case 'grok-cli':
      // xAI / Grok diagonal slash mark
      return (
        <svg {...common}>
          <path d="M4.5 18.8 14.5 5.2h3.4L7.9 18.8H4.5Z" fill="currentColor" />
          <path d="M5.2 5.2h3.3l4.1 5.6-1.7 2.3-5.7-7.9Z" fill="currentColor" />
          <path d="M13.4 13.7 15.1 11.4l4.1 7.4h-3.4l-2.4-5.1Z" fill="currentColor" />
        </svg>
      )

    case 'cursor-cli':
      // Cursor 3D isometric cube + pointer highlight
      return (
        <svg {...common}>
          <path d="M12 2.8 20 7.4v9.2L12 21.2 4 16.6V7.4L12 2.8Z" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
          <path d="M12 2.8 20 7.4 12 12 4 7.4 12 2.8Z" fill="currentColor" opacity="0.35" />
          <path d="M12 12v9.2M20 7.4 12 12" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      )

    case 'cloudflare':
      // Cloudflare stylized cloud mark
      return (
        <svg {...common}>
          <path
            d="M7.2 17.5h10.2a3.3 3.3 0 0 0 .5-6.5 4.8 4.8 0 0 0-9.2-1.4 3.4 3.4 0 0 0-1.5 7.9Z"
            fill="currentColor"
          />
        </svg>
      )

    case 'nvidia':
      // NVIDIA stylized spiral eye mark
      return (
        <svg {...common}>
          <path
            d="M3.2 12c2.2-3.7 5.5-5.5 9.2-5.5 3.4 0 6.4 1.6 8.4 4.7-2 3.8-5.1 5.8-8.8 5.8-2.9 0-5.4-1.2-7-3.4"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M7.8 12c1.2-1.9 2.9-2.8 4.9-2.8 1.8 0 3.4.8 4.5 2.4-1.1 1.9-2.6 2.9-4.6 2.9-1.4 0-2.5-.6-3.3-1.6"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      )

    case 'groq':
      // Groq geometric G bolt
      return (
        <svg {...common}>
          <path
            d="M17.2 8.2A6.6 6.6 0 1 0 18.4 13h-5.8"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="17.8" cy="16.5" r="2" fill="currentColor" />
        </svg>
      )

    case 'openrouter':
      // OpenRouter branching route arrows
      return (
        <svg {...common}>
          <path
            d="M4 12h6.5l4-5H19M10.5 12l4 5H19M16.8 4.8 19.3 7l-2.5 2.2M16.8 14.8 19.3 17l-2.5 2.2"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )

    case 'kimi':
      // Moonshot Kimi crescent + spark
      return (
        <svg {...common}>
          <path
            d="M15.8 17.8A6.8 6.8 0 0 1 9.5 5.4a7.2 7.2 0 1 0 9.1 9.8 6.6 6.6 0 0 1-2.8 2.6Z"
            fill="currentColor"
          />
          <path d="M17.2 5.2 18 7l1.8.8-1.8.8-.8 1.8-.8-1.8-1.8-.8 1.8-.8.8-1.8Z" fill="currentColor" />
        </svg>
      )

    case 'minimax':
      // MiniMax wave-spectrum M
      return (
        <svg {...common}>
          <path
            d="M4 16V9.2c0-1.6 2-2.2 2.9-.9L10 13l3.1-4.7c.9-1.3 2.9-.7 2.9.9V16M19.5 9.5v6.5"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )

    default:
      // Custom / Local endpoint mark
      return (
        <svg {...common}>
          <path
            d="M5 8h14M5 16h14"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <circle cx="9" cy="8" r="2.2" fill="currentColor" />
          <circle cx="15" cy="16" r="2.2" fill="currentColor" />
        </svg>
      )
  }
}

/** Circular brand orb with the provider's recognizable monochrome logo inside. */
export function ProviderLogoOrb({ id, size = 20 }: { id: BrandLogoId; size?: number }): JSX.Element {
  const iconSize = Math.max(11, Math.round(size * 0.65))
  return (
    <span
      aria-hidden="true"
      data-provider-orb={id}
      className="inline-flex shrink-0 items-center justify-center rounded-full text-white"
      style={{
        width: size,
        height: size,
        background: PROVIDER_MARK_BG[id] ?? 'var(--cl-primary)'
      }}
    >
      <ProviderLogo id={id} size={iconSize} />
    </span>
  )
}
