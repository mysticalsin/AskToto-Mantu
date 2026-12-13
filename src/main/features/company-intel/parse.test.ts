import { describe, expect, it } from 'vitest'
import {
  findFeedLinks,
  parseAshbyJobs,
  parseEdgarSubmissions,
  parseGdelt,
  parseGreenhouseJobs,
  parseLeverPostings,
  parseRss,
  parseWikipediaSummary
} from './parse'

const RSS = `<?xml version="1.0"?><rss version="2.0"><channel><title>News</title>
<item><title><![CDATA[Acme &amp; Co announces Q3 plan]]></title><link>https://news.acme.com/q3</link><pubDate>Wed, 12 Nov 2026 08:00:00 GMT</pubDate><description><![CDATA[<p>Cost <b>cuts</b> ahead.</p>]]></description></item>
<item><title>No date here</title><link>https://news.acme.com/x</link></item></channel></rss>`
const ATOM = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Atom item</title><link rel="alternate" href="https://acme.com/a"/><updated>2026-11-10T10:00:00Z</updated><summary>Short</summary></entry></feed>`

describe('parsers', () => {
  it('reads RSS: entities, CDATA, tags stripped, date as ISO day', () => {
    const items = parseRss(RSS)
    expect(items[0]).toEqual({
      title: 'Acme & Co announces Q3 plan',
      link: 'https://news.acme.com/q3',
      date: '2026-11-12',
      summary: 'Cost cuts ahead.'
    })
    expect(items[1]?.date).toBeNull()
  })
  it('reads Atom', () => {
    expect(parseRss(ATOM)[0]).toMatchObject({ title: 'Atom item', link: 'https://acme.com/a', date: '2026-11-10' })
  })
  it('reads RSS 2.0 <source url="..."> metadata and drops non-http(s) source URLs', () => {
    const gnews = `<rss version="2.0"><channel>
      <item><title>Airbus wins 50-jet order - Forbes</title><link>https://news.google.com/rss/articles/abc</link><pubDate>Tue, 08 Dec 2026 10:00:00 GMT</pubDate><source url="https://www.forbes.com">Forbes</source></item>
      <item><title>Spoofed item</title><link>https://news.google.com/rss/articles/def</link><pubDate>Tue, 08 Dec 2026 10:00:00 GMT</pubDate><source url="javascript:alert(1)">Evil</source></item>
    </channel></rss>`
    const items = parseRss(gnews)
    expect(items[0]).toEqual({
      title: 'Airbus wins 50-jet order - Forbes',
      link: 'https://news.google.com/rss/articles/abc',
      date: '2026-12-08',
      summary: '',
      sourceUrl: 'https://www.forbes.com',
      sourceLabel: 'Forbes'
    })
    expect(items[1]?.sourceUrl).toBeUndefined()
    expect(items[1]?.sourceLabel).toBe('Evil')
  })
  it('garbage and a huge item count give a bounded list', () => {
    expect(parseRss('not xml')).toEqual([])
    expect(
      parseRss(`<rss>${'<item><title>t</title><link>https://a.b/c</link></item>'.repeat(500)}</rss>`).length
    ).toBeLessThanOrEqual(50)
  })
  it('finds feed links in a page and resolves them against the page', () => {
    const html = `<head><link rel="alternate" type="application/rss+xml" href="/feed.xml"><link rel="alternate" type="application/atom+xml" href="https://other.com/f"></head>`
    expect(findFeedLinks(html, 'https://acme.com/')).toEqual(['https://acme.com/feed.xml', 'https://other.com/f'])
  })
  it('reads GDELT article lists', () => {
    const json = {
      articles: [
        {
          url: 'https://www.reuters.com/a',
          title: 'Acme cuts costs',
          seendate: '20261112T080000Z',
          domain: 'reuters.com'
        },
        { url: 'x', title: 7 }
      ]
    }
    expect(parseGdelt(json)).toEqual([
      { title: 'Acme cuts costs', link: 'https://www.reuters.com/a', date: '2026-11-12', domain: 'reuters.com' }
    ])
    expect(parseGdelt(null)).toEqual([])
  })
  it('reads EDGAR submissions into filings with a document link', () => {
    const json = {
      cik: '789019',
      name: 'MICROSOFT CORP',
      filings: {
        recent: {
          form: ['8-K', '4'],
          filingDate: ['2026-10-29', '2026-10-30'],
          accessionNumber: ['0000950170-26-000001', '0000950170-26-000002'],
          primaryDocument: ['a.htm', 'b.xml'],
          primaryDocDescription: ['Results', '']
        }
      }
    }
    const filings = parseEdgarSubmissions(json)
    expect(filings).toHaveLength(2)
    expect(filings[0]).toEqual({
      form: '8-K',
      date: '2026-10-29',
      description: 'Results',
      link: 'https://www.sec.gov/Archives/edgar/data/789019/000095017026000001/a.htm'
    })
  })
  it('reads a Wikipedia summary', () => {
    expect(
      parseWikipediaSummary({
        type: 'standard',
        title: 'Microsoft',
        description: 'American technology company',
        extract: 'Microsoft Corporation is a company.',
        content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Microsoft' } }
      })
    ).toEqual({
      title: 'Microsoft',
      description: 'American technology company',
      extract: 'Microsoft Corporation is a company.',
      link: 'https://en.wikipedia.org/wiki/Microsoft'
    })
    expect(parseWikipediaSummary({ type: 'disambiguation', title: 'X', extract: 'X may refer to' })).toBeNull()
  })
})

// Trimmed from real public responses (Microsoft's newsroom feed, an FT feed, Wikipedia's summary), read on 2026-11-25.
const REAL_MS_FEED = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>Source</title>
<atom:link href="https://news.microsoft.com/source/feed/" rel="self" type="application/rss+xml" /><link>https://news.microsoft.com/source/</link>
<image><url>https://news.microsoft.com/a.png</url><title>Source</title><link>https://news.microsoft.com/source/</link></image>
<item><title>3 questions that can help universities turn AI experiments into results</title><link>https://www.microsoft.com/en-us/education/blog/2026/11/how-higher-education-leaders/</link><dc:creator><![CDATA[sbaynes]]></dc:creator><pubDate>Mon, 23 Nov 2026 19:37:01 +0000</pubDate><category><![CDATA[Company News]]></category><description><![CDATA[<p>The post <a href="https://x">3 questions</a> appeared first on <a href="https://y">Source</a>.</p>]]></description></item></channel></rss>`
const REAL_FT = `<rss xmlns:atom="http://www.w3.org/2005/Atom" version="2.0"><channel><title><![CDATA[International homepage]]></title><link>https://www.ft.com</link><item><title><![CDATA[US stocks sell-off accelerates as AI trade cracks]]></title><link>https://www.ft.com/content/705eb84c?syn-25a6b1a6=1</link><description><![CDATA[Tech-heavy Nasdaq 100 is set to fall more than 3%]]></description><pubDate>Wed, 25 Nov 2026 09:10:00 GMT</pubDate></item></channel></rss>`

describe('real-shape fixtures', () => {
  it('reads a WordPress newsroom feed: the channel image is not an item, the creator tag is ignored', () => {
    const items = parseRss(REAL_MS_FEED)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      link: 'https://www.microsoft.com/en-us/education/blog/2026/11/how-higher-education-leaders/',
      date: '2026-11-23',
      summary: 'The post 3 questions appeared first on Source.'
    })
  })
  it('reads a publisher feed with CDATA titles', () => {
    expect(parseRss(REAL_FT)[0]).toMatchObject({
      title: 'US stocks sell-off accelerates as AI trade cracks',
      date: '2026-11-25'
    })
  })
  it('a newsroom page lists its feed first and the comment feeds after', () => {
    const html = `<link rel="alternate" type="application/rss+xml" title="Source &raquo; Feed" href="https://news.microsoft.com/source/feed/" /><link rel="alternate" type="application/rss+xml" title="Comments" href="https://news.microsoft.com/source/comments/feed/" />`
    expect(findFeedLinks(html, 'https://news.microsoft.com/')[0]).toBe('https://news.microsoft.com/source/feed/')
  })
  it('parses public Greenhouse, Lever, and Ashby job board feeds and skips non-https links', () => {
    const gh = parseGreenhouseJobs({
      jobs: [
        {
          title: 'VP of AI Engineering',
          absolute_url: 'https://boards.greenhouse.io/acme/jobs/1',
          updated_at: '2026-11-24T10:00:00Z',
          location: { name: 'Paris' },
          departments: [{ name: 'Engineering' }]
        },
        { title: 'Insecure', absolute_url: 'http://evil.example/1' }
      ]
    })
    expect(gh.total).toBe(2)
    expect(gh.jobs).toEqual([
      {
        title: 'VP of AI Engineering',
        department: 'Engineering',
        location: 'Paris',
        url: 'https://boards.greenhouse.io/acme/jobs/1',
        date: '2026-11-24'
      }
    ])

    const lever = parseLeverPostings([
      {
        text: 'Enterprise Account Executive',
        hostedUrl: 'https://jobs.lever.co/acme/2',
        createdAt: Date.parse('2026-11-20T00:00:00Z'),
        categories: { department: 'Sales', location: 'London' }
      }
    ])
    expect(lever.jobs[0]).toMatchObject({
      title: 'Enterprise Account Executive',
      department: 'Sales',
      location: 'London',
      date: '2026-11-20'
    })

    const ashby = parseAshbyJobs({
      jobs: [
        {
          title: 'Head of Security',
          jobUrl: 'https://jobs.ashbyhq.com/acme/3',
          publishedAt: '2026-11-22T09:00:00Z',
          department: 'Security',
          location: 'Remote'
        }
      ]
    })
    expect(ashby.jobs[0]).toMatchObject({
      title: 'Head of Security',
      department: 'Security',
      location: 'Remote',
      date: '2026-11-22'
    })
  })
})
