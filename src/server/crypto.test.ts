import { describe, it, expect } from 'vitest'
import { encrypt, decrypt } from './crypto'
describe('secret storage', () => {
  it('randomizes ciphertext and rejects tampering and cross-purpose substitution', () => {
    const first = encrypt('sensitive-value', 'totp:user-a'),
      second = encrypt('sensitive-value', 'totp:user-a')
    expect(first).not.toBe(second)
    expect(first).not.toContain('sensitive-value')
    expect(decrypt(first, 'totp:user-a')).toBe('sensitive-value')
    expect(() => decrypt(first, 'totp:user-b')).toThrow()
    const modified = Buffer.from(first, 'base64')
    modified[20] ^= 0xff
    expect(() => decrypt(modified.toString('base64'), 'totp:user-a')).toThrow()
  })
})
