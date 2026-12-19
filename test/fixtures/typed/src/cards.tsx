import { useI18n } from './i18n'
export function Card() {
  const { t } = useI18n()
  return <h2 title={t.card.used}>x</h2>
}
export function OtherCard() {
  const { t } = useI18n()
  return <h2>{t.card.other}</h2>
}
