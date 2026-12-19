export const ka = {
  home: { title: 'მთავარი', hi: (_: string) => `გამარჯობა` },
  days: ['ორშ', 'სამ'],
  kinds: { a: 'ა', b: 'ბ', c: 'გ' } as Record<string, string>,
  errors: { x: 'შეცდომა' } as Record<string, string>,
  count: (n: number) => `${n} ცალი`,
  alias: { one: 'ერთი', two: 'ორი', three: 'სამი' },
  card: { used: 'ბარათი', other: 'სხვა' },
  brand: 'Atlas',
  unused: '',
  footer: { legal: 'იურიდიული' },
}
