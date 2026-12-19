import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Scanner } from '../dist/scan.js'
import { componentsOf, pagesShowing, sections } from '../ui/components.js'

const scan = (dir) => new Scanner(fileURLToPath(new URL(dir, import.meta.url))).scan()

test('components: each once, with every page that shows it', () => {
  const s = scan('../examples/shop')
  const list = componentsOf(s)
  assert.deepEqual(list.map((c) => c.component), ['Cart', 'Home', 'Order', 'ProductCard'])
  const card = list.at(-1)
  assert.deepEqual(card.pages, ['/', '/cart'])
  assert.deepEqual(card.keys.toSorted(), ['product.add', 'product.price', 'product.soldOut'])
  assert.deepEqual(sections(list).map(([title, l]) => [title, l.length]), [['On several pages', 1], ['On one page', 3]])
})

test('components: layouts, page titles and unreached code', () => {
  const s = scan('./fixtures/typed')
  const list = componentsOf(s)
  const named = Object.fromEntries(sections(list).map(([title, l]) => [title, l.map((c) => c.component)]))
  assert.deepEqual(named, {
    'On several pages': ['Root'],
    'On one page': ['Card', 'Home', 'Shop', 'errorText'],
    'Page titles': ['Route'],
    'Not on any page': ['OtherCard'],
  })
  const root = list.find((c) => c.component === 'Root')
  assert.deepEqual(pagesShowing(root, s.pages).map((p) => p.id), ['/', '/shop/'])
  assert.deepEqual(new Set(list.flatMap((c) => c.usages)).size, s.usages.length)
})
