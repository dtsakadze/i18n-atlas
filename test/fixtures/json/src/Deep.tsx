export default function Deep() {
  const { t } = useTranslation()
  return <p>{t('items', { count: 2 })}</p>
}
