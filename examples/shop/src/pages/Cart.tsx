import { useTranslation } from 'react-i18next'
import { ProductCard } from '../components/ProductCard'

export function Cart({ count }: { count: number }) {
  const { t } = useTranslation()
  if (!count) return <p>{t('cart.empty')}</p>
  return (
    <main>
      <h1>{t('cart.title')}</h1>
      <p>{t('cart.items', { count })}</p>
      <ProductCard name="Yirgacheffe" price="€12" stock={4} />
      <button>{t('cart.checkout')}</button>
    </main>
  )
}
