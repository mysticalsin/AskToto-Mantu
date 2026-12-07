import { describe, expect, it } from 'vitest'
import {
  bklitComposedChart,
  bklitFunnelChart,
  bklitGaugeChart,
  bklitHeatmapChart,
  bklitLiveLineChart,
  bklitRingChart,
  bklitSparkline,
  bklitWaterfallChart
} from './bklit-charts'
import { BKLIT_CSS } from './spa/css-bklit'

describe('Top 7 Bklit-inspired chart components', () => {
  it('renders Funnel, Composed, Ring, Waterfall, Heatmap, Live Line, Gauge, and Sparkline with zero inline style= and zero em dashes', () => {
    const funnel = bklitFunnelChart(
      [
        { id: 'provisioned', label: 'Provisioned', description: 'Total seats', count: 10, stepConversionPct: 100 },
        { id: 'active', label: 'Active', description: 'Sent >= 1 msg', count: 7, stepConversionPct: 70 }
      ],
      '3 seats installed but not yet activated'
    )
    const composed = bklitComposedChart(
      [
        { label: 'Dec 01', bars: 12, line: 4 },
        { label: 'Dec 02', bars: 28, line: 6, extra: '3 recaps' }
      ],
      { id: 't1', barLabel: 'msgs', lineLabel: 'active users', ariaLabel: 'Daily activity' }
    )
    const ring = bklitRingChart(
      [
        { id: 'lic', label: 'Licensed', pct: 80, valueText: '80%', detail: '8 of 10', tone: 'accent' },
        { id: 'act', label: 'Active', pct: 60, valueText: '60%', detail: '6 active', tone: 'live' },
        { id: 'hab', label: 'Habitual', pct: 40, valueText: '40%', detail: '4 habitual', tone: 'info' }
      ],
      { centerValue: '60%', centerLabel: 'Adopted', ariaLabel: 'Adoption rings' }
    )
    const waterfall = bklitWaterfallChart(
      [
        { label: 'Productivity', amount: 1200, kind: 'gain', formatted: '+$1,200', detail: '12h saved' },
        { label: 'Demodesk', amount: 390, kind: 'gain', formatted: '+$390', detail: '10 seats' },
        { label: 'AI Spend', amount: -45, kind: 'loss', formatted: '-$45', detail: '100 asks' },
        { label: 'Net Value', amount: 1545, kind: 'total', formatted: '$1,545', detail: '34x ROI' }
      ],
      { ariaLabel: 'ROI bridge' }
    )
    const heatmap = bklitHeatmapChart([
      { label: 'Nov 16', size: 8, cells: [100, 75, 50, 25, 0] }
    ])
    const live = bklitLiveLineChart([1, 4, 2, 7, 5], {
      id: 'live-t',
      unitLabel: 'heartbeats',
      ariaLabel: 'Live telemetry'
    })
    const gauge = bklitGaugeChart(78, {
      label: 'Prompt Cache Hit',
      subLabel: 'Saved $12.40',
      ariaLabel: 'Cache hit gauge'
    })
    const spark = bklitSparkline([2, 5, 3, 9], { id: 'sp-t', unitLabel: 'msgs' })

    const allHtml = [funnel, composed, ring, waterfall, heatmap, live, gauge, spark].join('\n')
    expect(allHtml).not.toContain('style="')
    expect(allHtml).not.toContain('—')

    expect(funnel).toContain('data-bk-funnel')
    expect(funnel).toContain('bk-funnel-halo')
    expect(funnel).toContain('bk-funnel-flow')
    expect(composed).toContain('data-bk-composed')
    expect(composed).toContain('data-bk-crosshair')
    expect(ring).toContain('data-bk-ring')
    expect(ring).toContain('data-bk-ring-center-val')
    expect(waterfall).toContain('data-bk-waterfall')
    expect(waterfall).toContain('bk-wf-conn')
    expect(heatmap).toContain('data-bk-heatmap')
    expect(heatmap).toContain('data-bk-heat-lvl="4"')
    expect(live).toContain('data-bk-live-chart')
    expect(live).toContain('bk-beacon-halo')
    expect(gauge).toContain('data-bk-gauge')
    expect(gauge).toContain('78%')
    expect(spark).toContain('data-bk-spark')
    expect(spark).toContain('bk-spark-area')
  })

  it('uses only CSS tokens in BKLIT_CSS (zero hex color literals)', () => {
    expect(BKLIT_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(BKLIT_CSS).toContain('prefers-reduced-motion')
  })

  it('renders honest empty states when telemetry is zero or unconfigured', () => {
    expect(bklitComposedChart([{ label: 'Dec 01', bars: 0, line: 0 }], { id: 'e', barLabel: 'm', lineLabel: 'u', ariaLabel: 'e' })).toContain('No active users')
    expect(bklitWaterfallChart([{ label: 'Net', amount: 0, kind: 'total', formatted: '$0', detail: '' }], { ariaLabel: 'w' })).toContain('Configure blended hourly rate')
    expect(bklitGaugeChart(null, { label: 'Cache', subLabel: '0 msgs', ariaLabel: 'g' })).toContain('n/a')
  })
})
