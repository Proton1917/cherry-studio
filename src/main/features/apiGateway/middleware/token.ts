import { timingSafeEqual } from 'node:crypto'

export function isValidToken(token: string, apiKey: string): boolean {
  const tokenBytes = Buffer.from(token, 'utf8')
  const keyBytes = Buffer.from(apiKey, 'utf8')
  return tokenBytes.length === keyBytes.length && timingSafeEqual(tokenBytes, keyBytes)
}
