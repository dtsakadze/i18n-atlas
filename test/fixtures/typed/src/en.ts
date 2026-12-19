import { footer } from './en-footer'
export const en = {
  home: { title: 'Home', hi: (name: string) => `Hi ${name}` },
  days: ['Mon', 'Tue'],
  kinds: { a: 'Kind A', b: 'Kind B', c: 'Kind C' } as Record<string, string>,
  errors: { x: 'X failed', y: 'Y failed' } as Record<string, string>,
  count: (n: number) => (n === 1 ? 'one' : `${n} items`),
  alias: { one: 'Alias one', two: 'Alias two', three: 'Alias three' },
  card: { used: 'Card', other: 'Other card' },
  brand: 'Atlas',
  unused: 'Never used',
  footer,
}
