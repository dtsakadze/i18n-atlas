import { useTranslation } from 'react-i18next'

export function ProductCard({ name, price, stock }: { name: string; price: string; stock: number }) {
  const { t } = useTranslation()
  return (
    <article>
      <h2>{name}</h2>
      <p>{t('product.price', { price })}</p>
      <button disabled={!stock}>{stock ? t('product.add') : t('product.soldOut')}</button>
    </article>
  )
}
