import { describe, expect, it } from 'vitest'
import { applyNumberAndCurrencyStyling } from './number-styling'

describe('number-styling (V4)', () => {
  it('merges unit-anchored numeric fragments while skipping years 1900..2099', () => {
    expect(applyNumberAndCurrencyStyling('The invoice is 120 5 euros')).toBe('The invoice is €125')
    expect(applyNumberAndCurrencyStyling('Growth hit 20 5 percent')).toBe('Growth hit 25 percent')
    expect(applyNumberAndCurrencyStyling('Total reached 1000 20 5 euros')).toBe('Total reached €1,025')
    expect(applyNumberAndCurrencyStyling('Fee is 3000 500 euros')).toBe('Fee is €3,500')

    // Years 1900..2099 are never merged
    expect(applyNumberAndCurrencyStyling('In 2024 5 percent grew')).toBe('In 2024 5 percent grew')
    expect(applyNumberAndCurrencyStyling('Since 1999 5 percent rose')).toBe('Since 1999 5 percent rose')
    expect(applyNumberAndCurrencyStyling('In 2000 50 percent voted')).toBe('In 2000 50 percent voted')
  })

  it('styles EUR, USD, GBP, and CHF currencies with thousands separators and cents combining', () => {
    expect(applyNumberAndCurrencyStyling('Pay 50 euros today')).toBe('Pay €50 today')
    expect(applyNumberAndCurrencyStyling('Budget is 2500 euros')).toBe('Budget is €2,500')
    expect(applyNumberAndCurrencyStyling('Cost is 50 dollars')).toBe('Cost is $50')
    expect(applyNumberAndCurrencyStyling('Estimate is 2500 dollars')).toBe('Estimate is $2,500')
    expect(applyNumberAndCurrencyStyling('Ticket is 50 pounds')).toBe('Ticket is £50')
    expect(applyNumberAndCurrencyStyling('Fee is 2500 Swiss francs')).toBe('Fee is CHF 2,500')

    // Cents / pence / centimes combining
    expect(applyNumberAndCurrencyStyling('Total is €50 and 20 cents')).toBe('Total is €50.20')
    expect(applyNumberAndCurrencyStyling('Total is 50 euros and 20 cents')).toBe('Total is €50.20')
    expect(applyNumberAndCurrencyStyling('Total is $5 and 50 cents')).toBe('Total is $5.50')
    expect(applyNumberAndCurrencyStyling('Total is $5 and 5 cents')).toBe('Total is $5.05')
    expect(applyNumberAndCurrencyStyling('Total is £12 and 8 pence')).toBe('Total is £12.08')

    // Foreign qualified currencies and weights stay untouched
    expect(applyNumberAndCurrencyStyling('Pay 50 Australian dollars')).toBe('Pay 50 Australian dollars')
    expect(applyNumberAndCurrencyStyling('Pay 120 Canadian dollars')).toBe('Pay 120 Canadian dollars')
    expect(applyNumberAndCurrencyStyling('Carry 50 pounds of flour')).toBe('Carry 50 pounds of flour')
  })

  it('recomposes 10-digit and cue-backed 7-digit phone numbers while blocking anti-cues and currency/percent adjacency', () => {
    expect(applyNumberAndCurrencyStyling('call 514 555 1234')).toBe('call 514-555-1234')
    expect(applyNumberAndCurrencyStyling('reach me at 514 555 12 34')).toBe('reach me at 514-555-1234')
    expect(applyNumberAndCurrencyStyling('514 555 1234 is the desk')).toBe('514-555-1234 is the desk')
    expect(applyNumberAndCurrencyStyling('phone 555 1234')).toBe('phone 555-1234')
    expect(applyNumberAndCurrencyStyling('dial 1 514 555 1234')).toBe('dial 1-514-555-1234')

    // Bare 7-digit without phone cue stays untouched
    expect(applyNumberAndCurrencyStyling('Room 555 1234 is open')).toBe('Room 555 1234 is open')

    // Anti-cues block formatting even when "number" is present
    const blocked = [
      'invoice 514 555 1234',
      'order number 514 555 1234',
      'account 514 555 1234',
      'id 514 555 1234',
      'reference 514 555 1234',
      'ticket 514 555 1234',
      'sku 514 555 1234',
      'serial 514 555 1234',
      'tracking 514 555 1234',
      'pin 555 1234',
      'code 514 555 1234'
    ]
    for (const sample of blocked) {
      expect(applyNumberAndCurrencyStyling(sample), sample).toBe(sample)
    }

    // Currency / percent adjacency blocks phone formatting
    expect(applyNumberAndCurrencyStyling('€514 555 1234')).toBe('€514 555 1234')
    expect(applyNumberAndCurrencyStyling('514 555 1234 percent')).toBe('514 555 1234 percent')
  })
})
