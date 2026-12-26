import { deflateRawSync, deflateSync } from 'node:zlib'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { normalizeDocumentBuffer, DOC_NORMALIZER_LIMITS } from './document-normalizer'
import { inspectFile } from './inspect'

/** Minimal deterministic ZIP builder (stored or deflated) for clean-room unit tests. */
function buildZip(entries: Array<{ name: string; content: string | Buffer; compress?: boolean }>): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const raw = typeof entry.content === 'string' ? Buffer.from(entry.content, 'utf8') : entry.content
    const useDeflate = entry.compress !== false
    const data = useDeflate ? deflateRawSync(raw) : raw
    const method = useDeflate ? 8 : 0

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(0, 14) // crc32 ignored by reader
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    localParts.push(local, nameBuf, data)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(0, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt32LE(offset, 42)
    centralParts.push(central, nameBuf)

    offset += local.length + nameBuf.length + data.length
  }

  const centralBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralBuf, eocd])
}

describe('document-normalizer (offline pure-Node extraction)', () => {
  it('extracts paragraphs, headings, and tables from .docx', () => {
    const docXml = `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Executive Summary</w:t></w:r></w:p>
          <w:p><w:r><w:t>Revenue grew 18% in Q3 &amp; margin held at 34%.</w:t></w:r></w:p>
          <w:tbl>
            <w:tr><w:tc><w:p><w:r><w:t>Region</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>ARR</w:t></w:r></w:p></w:tc></w:tr>
            <w:tr><w:tc><w:p><w:r><w:t>EMEA</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>4.2M</w:t></w:r></w:p></w:tc></w:tr>
          </w:tbl>
        </w:body>
      </w:document>`
    const zip = buildZip([{ name: 'word/document.xml', content: docXml }])
    const res = normalizeDocumentBuffer('.docx', zip)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.markdown).toContain('# Executive Summary')
    expect(res.markdown).toContain('Revenue grew 18% in Q3 & margin held at 34%.')
    expect(res.markdown).toContain('| Region | ARR |')
    expect(res.markdown).toContain('| EMEA | 4.2M |')
  })

  it('extracts ordered slides and speaker notes from .pptx', () => {
    const slide1 = `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>Account Plan 2026</a:t></a:r></a:p></p:sld>`
    const slide2 = `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>Key Risks</a:t></a:r></a:p></p:sld>`
    const note1 = `<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>Emphasize EU data residency.</a:t></a:r></a:p></p:notes>`
    const zip = buildZip([
      { name: 'ppt/slides/slide2.xml', content: slide2 },
      { name: 'ppt/slides/slide1.xml', content: slide1 },
      { name: 'ppt/notesSlides/notesSlide1.xml', content: note1 }
    ])
    const res = normalizeDocumentBuffer('.pptx', zip)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.markdown.indexOf('## Slide 1')).toBeLessThan(res.markdown.indexOf('## Slide 2'))
    expect(res.markdown).toContain('Account Plan 2026')
    expect(res.markdown).toContain('Notes: Emphasize EU data residency.')
    expect(res.markdown).toContain('Key Risks')
  })

  it('extracts sharedStrings and tabular sheets from .xlsx', () => {
    const workbook = `<workbook><sheets><sheet name="Forecast" sheetId="1"/></sheets></workbook>`
    const sharedStrings = `<sst><si><t>Client</t></si><si><t>Status</t></si><si><t>Airbus</t></si><si><t>Committed</t></si></sst>`
    const sheet1 = `<worksheet><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
      <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row>
    </sheetData></worksheet>`
    const zip = buildZip([
      { name: 'xl/workbook.xml', content: workbook },
      { name: 'xl/sharedStrings.xml', content: sharedStrings },
      { name: 'xl/worksheets/sheet1.xml', content: sheet1 }
    ])
    const res = normalizeDocumentBuffer('.xlsx', zip)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.markdown).toContain('## Forecast')
    expect(res.markdown).toContain('| Client | Status |')
    expect(res.markdown).toContain('| Airbus | Committed |')
  })

  it('extracts .odt content.xml text', () => {
    const contentXml = `<office:document-content xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
      <text:h text:outline-level="2">Proposal Scope</text:h>
      <text:p>Three milestones delivered across Q2.</text:p>
    </office:document-content>`
    const zip = buildZip([{ name: 'content.xml', content: contentXml }])
    const res = normalizeDocumentBuffer('.odt', zip)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.markdown).toContain('## Proposal Scope')
    expect(res.markdown).toContain('Three milestones delivered across Q2.')
  })

  it('extracts plain and FlateDecode PDFs including ToUnicode hex maps', () => {
    const plainPdf = Buffer.from(
      '%PDF-1.4\n1 0 obj\n<< /Length 44 >>\nstream\nBT (Renewal target is 1.2M EUR) Tj ET\nendstream\nendobj\n%%EOF',
      'latin1'
    )
    const plainRes = normalizeDocumentBuffer('.pdf', plainPdf)
    expect(plainRes.ok).toBe(true)
    if (plainRes.ok) expect(plainRes.markdown).toContain('Renewal target is 1.2M EUR')

    const cmap = 'beginbfchar\n<01> <004F>\n<02> <004B>\nendbfchar'
    const textStream = deflateSync(Buffer.from('BT [<01><02> -120 ( signed)] TJ ET', 'latin1'))
    const flatePdf = Buffer.concat([
      Buffer.from(`%PDF-1.7\n1 0 obj\n<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream\nendobj\n`, 'latin1'),
      Buffer.from(`2 0 obj\n<< /Filter /FlateDecode /Length ${textStream.length} >>\nstream\n`, 'latin1'),
      textStream,
      Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1')
    ])
    const flateRes = normalizeDocumentBuffer('.pdf', flatePdf)
    expect(flateRes.ok).toBe(true)
    if (flateRes.ok) expect(flateRes.markdown).toContain('OK signed')
  })

  it('extracts headers and decoded bodies from .eml and strips scripts from .html / .svg', () => {
    const eml = [
      'From: Claire Martin <claire@client.example>',
      'To: Tony <tony@mantu.example>',
      'Subject: Pricing follow-up',
      'Date: Tue, 9 Dec 2026 09:00:00 +0100',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      'Can we review the T&M rates=20tomorrow?'
    ].join('\r\n')
    const emlRes = normalizeDocumentBuffer('.eml', Buffer.from(eml, 'utf8'))
    expect(emlRes.ok).toBe(true)
    if (emlRes.ok) {
      expect(emlRes.markdown).toContain('Subject: Pricing follow-up')
      expect(emlRes.markdown).toContain('Can we review the T&M rates tomorrow?')
    }

    const html = `<html><head><style>body{color:red}</style><script>alert(1)</script></head>
      <body><h1>Quarterly Brief</h1><p>Net retention rose to 114%.</p></body></html>`
    const htmlRes = normalizeDocumentBuffer('.html', Buffer.from(html, 'utf8'))
    expect(htmlRes.ok).toBe(true)
    if (htmlRes.ok) {
      expect(htmlRes.markdown).not.toContain('alert(1)')
      expect(htmlRes.markdown).toContain('# Quarterly Brief')
      expect(htmlRes.markdown).toContain('Net retention rose to 114%.')
    }

    const svg = `<svg><title>Pipeline</title><text>Closed Won</text></svg>`
    const svgRes = normalizeDocumentBuffer('.svg', Buffer.from(svg, 'utf8'))
    expect(svgRes.ok).toBe(true)
    if (svgRes.ok) {
      expect(svgRes.markdown).toContain('Pipeline')
      expect(svgRes.markdown).toContain('Closed Won')
    }
  })

  it('rejects invalid magic bytes and zip-bomb expansion ratios', () => {
    expect(normalizeDocumentBuffer('.pdf', Buffer.from('not a pdf'))).toEqual({
      ok: false,
      reason: 'invalid-magic'
    })
    expect(normalizeDocumentBuffer('.docx', Buffer.from('not a zip'))).toEqual({
      ok: false,
      reason: 'invalid-magic'
    })

    // 1 MiB of 'A' deflates to ~1 KiB -> > 400x expansion ratio triggers zip-limit
    const bomb = buildZip([{ name: 'word/document.xml', content: Buffer.alloc(1_000_000, 0x41), compress: true }])
    const bombRes = normalizeDocumentBuffer('.docx', bomb)
    expect(bombRes).toEqual({ ok: false, reason: 'zip-limit' })
  })

  it('handles real-world edge cases: self-closing XLSX/DOCX tags, DOCX breaks/headers, PDF ET & nested dicts, nested multipart EML', () => {
    // 1. XLSX self-closing empty formatted cell before shared string cell + boolean cell
    const xlsxZip = buildZip([
      { name: 'xl/workbook.xml', content: '<workbook><sheets><sheet name="Deals" r:id="rId1"/></sheets></workbook>' },
      {
        name: 'xl/_rels/workbook.xml.rels',
        content: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'
      },
      { name: 'xl/sharedStrings.xml', content: '<sst><si><t>Airbus</t></si></sst>' },
      {
        name: 'xl/worksheets/sheet1.xml',
        content:
          '<worksheet><sheetData><row r="1"><c r="A1" s="12"/><c r="B1" t="s"><v>0</v></c><c r="C1" t="b"><v>1</v></c></row></sheetData></worksheet>'
      }
    ])
    const xlsxRes = normalizeDocumentBuffer('.xlsx', xlsxZip)
    expect(xlsxRes.ok).toBe(true)
    if (xlsxRes.ok) {
      expect(xlsxRes.markdown).toContain('Airbus')
      expect(xlsxRes.markdown).toContain('TRUE')
    }

    // 2. DOCX self-closing <w:p/> + <w:br/> + header1.xml
    const docxZip = buildZip([
      { name: 'word/header1.xml', content: '<w:hdr><w:p><w:r><w:t>CONFIDENTIAL BRIEF</w:t></w:r></w:p></w:hdr>' },
      {
        name: 'word/document.xml',
        content:
          '<w:document><w:body><w:p/><w:p><w:r><w:t>Line One</w:t><w:br/><w:t>Line Two</w:t></w:r></w:p></w:body></w:document>'
      }
    ])
    const docxRes = normalizeDocumentBuffer('.docx', docxZip)
    expect(docxRes.ok).toBe(true)
    if (docxRes.ok) {
      expect(docxRes.markdown).toContain('CONFIDENTIAL BRIEF')
      expect(docxRes.markdown).toContain('Line One\nLine Two')
    }

    // 3. PDF with nested /DecodeParms << ... >>, uppercase "ET" inside string, WinAnsi € (0x80), and array beginbfrange
    const arrayCmap = 'beginbfrange\n<01> <02> [<0041> <0042>]\nendbfrange'
    const pdfBody = deflateSync(
      Buffer.from('BT (CONTRAT ET CONDITIONS 500\x80) Tj [<01><02> -220 (OK)] TJ ET', 'latin1')
    )
    const complexPdf = Buffer.concat([
      Buffer.from(
        `%PDF-1.7\n1 0 obj\n<< /Length ${arrayCmap.length} >>\nstream\n${arrayCmap}\nendstream\nendobj\n`,
        'latin1'
      ),
      Buffer.from(
        `2 0 obj\n<< /Filter /FlateDecode /DecodeParms << /Predictor 1 >> /Length ${pdfBody.length} >>\nstream\n`,
        'latin1'
      ),
      pdfBody,
      Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1')
    ])
    const pdfRes = normalizeDocumentBuffer('.pdf', complexPdf)
    expect(pdfRes.ok).toBe(true)
    if (pdfRes.ok) {
      expect(pdfRes.markdown).toContain('CONTRAT ET CONDITIONS 500€')
      expect(pdfRes.markdown).toContain('AB OK')
    }

    // 4. Nested multipart/mixed -> multipart/alternative EML with RFC 2047 UTF-8 subject
    const nestedEml = [
      'From: Claire <claire@client.example>',
      'Subject: =?UTF-8?B?UmVub3V2ZWxsZW1lbnQgQ29udHJhdA==?=',
      'Content-Type: multipart/mixed; boundary="outer"',
      '',
      '--outer',
      'Content-Type: multipart/alternative; boundary="inner"',
      '',
      '--inner',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Budget validé pour Q1.',
      '--inner--',
      '--outer',
      'Content-Type: application/pdf',
      'Content-Disposition: attachment; filename="quote.pdf"',
      '',
      'binary',
      '--outer--'
    ].join('\r\n')
    const emlRes = normalizeDocumentBuffer('.eml', Buffer.from(nestedEml, 'utf8'))
    expect(emlRes.ok).toBe(true)
    if (emlRes.ok) {
      expect(emlRes.markdown).toContain('Subject: Renouvellement Contrat')
      expect(emlRes.markdown).toContain('Budget validé pour Q1.')
    }
  })

  it('bounds huge extracted text cleanly to maxOutputChars', () => {
    const huge = `<p>${'A'.repeat(DOC_NORMALIZER_LIMITS.maxOutputChars + 5000)}</p>`
    const res = normalizeDocumentBuffer('.html', Buffer.from(huge, 'utf8'))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.truncated).toBe(true)
    expect(res.markdown.length).toBeLessThanOrEqual(DOC_NORMALIZER_LIMITS.maxOutputChars)
  })
})

describe('inspectFile integration with normalized documents', () => {
  let dir = ''
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'metis-doc-inspect-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('accepts a valid .docx through inspectFile as kind=text without changing AttachmentKind', async () => {
    const docXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Board deck approved</w:t></w:r></w:p></w:body></w:document>`
    const p = join(dir, 'brief.docx')
    await writeFile(p, buildZip([{ name: 'word/document.xml', content: docXml }]))
    const res = await inspectFile(p, () => false)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.kind).toBe('text')
    expect(res.name).toBe('brief.docx')
    expect(res.data.toString('utf8')).toContain('Board deck approved')
  })
})
