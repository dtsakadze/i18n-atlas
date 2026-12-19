import { useTranslation } from 'react-i18next'
import { ProductCard } from '../components/ProductCard'

export function Home() {
  const { t } = useTranslation()
  return (
    <main>
      <h1>{t('home.title')}</h1>
      <p>{t('home.subtitle')}</p>
      <input type="search" placeholder={t('home.search')} />
      <ProductCard name="Yirgacheffe" price="€12" stock={4} />
    </main>
  )
}
