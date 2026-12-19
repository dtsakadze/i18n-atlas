import { useTranslation } from 'react-i18next'

type Status = 'packed' | 'sent' | 'delivered'

export function Order({ number, status }: { number: string; status: Status }) {
  const { t } = useTranslation()
  return (
    <main>
      <h1>{t('order.title', { number })}</h1>
      <strong>{t(`order.status.${status}`)}</strong>
    </main>
  )
}
