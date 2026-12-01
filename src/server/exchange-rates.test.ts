import { expect, it } from 'vitest'
import { parseExchangeRate } from './exchange-rates'
import { convertedSubscriptionPrice } from '../pricing'

it('validates the source date and bounds cache lifetime without extending old daily rates', () => {
  const now = Date.parse('2026-11-13T12:00:00Z')
  const rate = parseExchangeRate({ date: '2026-11-12', usd: { cny: 6.6684552 } }, now)
  expect(rate.rateE8).toBe(666845520)
  expect(rate.expiresAt).toBe('2026-11-15T00:00:00.000Z')
  expect(
    parseExchangeRate({ date: '2026-11-12', usd: { cny: 6.6684552 } }, now + 3600000).expiresAt,
  ).toBe(rate.expiresAt)
  for (const input of [
    { date: '2026-11-10', usd: { cny: 7 } },
    { date: '2026-11-14', usd: { cny: 7 } },
    { date: '2026-02-30', usd: { cny: 7 } },
    { date: '2026-11-13', usd: { cny: 0 } },
    { date: '2026-11-13', usd: { cny: -7 } },
    { date: '2026-11-13', usd: { cny: '7' } },
    { date: '2026-11-13', usd: { cny: 101 } },
    { date: '2026-11-13', usd: {} },
    null,
  ])
    expect(() => parseExchangeRate(input, now)).toThrow('INVALID_EXCHANGE_RATE')
})

it('converts a Misebako USD total using the fetched rate and rounds only at the payable step', () => {
  const { rateE8 } = parseExchangeRate(
    { date: '2026-11-12', usd: { cny: 6.6684552 } },
    Date.parse('2026-11-13T12:00:00Z'),
  )
  expect(convertedSubscriptionPrice(2000, rateE8)).toBe(13337)
  expect(convertedSubscriptionPrice(2000, rateE8, 100)).toBe(13400)
})

it('reads the USDT/CNY pair directly without treating a USD quote as a USDT quote', () => {
  const now = Date.parse('2026-11-13T12:00:00Z')
  const data = { date: '2026-11-13', usd: { cny: 7 }, usdt: { cny: 7.01234567 } }
  expect(parseExchangeRate(data, now, 'USD').rateE8).toBe(700000000)
  expect(parseExchangeRate(data, now, 'USDT').rateE8).toBe(701234567)
  expect(() => parseExchangeRate({ date: data.date, usd: data.usd }, now, 'USDT')).toThrow(
    'INVALID_EXCHANGE_RATE',
  )
  expect(() => parseExchangeRate({ ...data, date: '2026-11-09' }, now, 'USDT')).toThrow(
    'INVALID_EXCHANGE_RATE',
  )
})
