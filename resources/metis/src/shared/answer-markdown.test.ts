import { describe, expect, it } from 'vitest'
import { latexToPlain, mathToPlainText, normalizeFences, prepareAnswerMarkdown } from './answer-markdown'

const CODE = 'def reverse_string(s: str) -> str:\n    return s[::-1]'

describe('normalizeFences', () => {
  it('leaves a well formed fence untouched', () => {
    const md = `\`\`\`python\n${CODE}\n\`\`\`\n\nSlicing walks backward.`
    expect(normalizeFences(md)).toBe(md)
  })
  it('opens out a whole fence written on one line', () => {
    expect(normalizeFences('```python def f(): return 1```')).toContain('```python\ndef f(): return 1\n```')
    expect(normalizeFences('```def f(): return 1```')).toContain('```\ndef f(): return 1\n```')
  })
  it('puts a glued closing fence and a glued opener on their own lines', () => {
    expect(normalizeFences('```python\nreturn s[::-1]```\nDone.')).toBe('```python\nreturn s[::-1]\n```\nDone.')
    expect(normalizeFences('Here: ```python\nx = 1\n```')).toBe('Here: \n```python\nx = 1\n```')
  })
  it('turns CRLF into LF and is idempotent', () => {
    const once = normalizeFences('```python\r\nx = 1\r\n```\r\n')
    expect(once).not.toContain('\r')
    expect(normalizeFences(once)).toBe(once)
  })
  it('survives a half-streamed fence', () => {
    expect(normalizeFences('```python\ndef f(')).toBe('```python\ndef f(')
  })
})

describe('math as readable text', () => {
  it('renders the QA expression without LaTeX', () => {
    expect(mathToPlainText('Scattering goes as $\\propto 1/\\lambda^4$.')).toBe('Scattering goes as ∝ 1/λ⁴.')
  })
  it('handles fractions, roots, scripts and display math', () => {
    expect(latexToPlain('\\frac{a}{b} + \\sqrt{x}')).toBe('(a)/(b) + √(x)')
    expect(latexToPlain('E = mc^2 \\times x_{1}')).toBe('E = mc² × x₁')
    expect(mathToPlainText('$$\\alpha \\leq \\beta$$')).toBe('α ≤ β')
    expect(mathToPlainText('\\(x^{n+1}\\)')).toBe('x^(n+1)')
  })
  it('never touches prices or code', () => {
    expect(mathToPlainText('It costs $5 and $10 today.')).toBe('It costs $5 and $10 today.')
    const code = '```bash\necho "$\\alpha"\n```'
    expect(mathToPlainText(code)).toBe(code)
    expect(mathToPlainText('use `$x^2$` literally')).toBe('use `$x^2$` literally')
  })
  it('prepareAnswerMarkdown chains both', () => {
    expect(prepareAnswerMarkdown('$\\pi r^2$\r\n')).toBe('π r²\n')
  })
})
