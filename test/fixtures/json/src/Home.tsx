import { Lazy } from './lazy'
export function Home({ status, key }: { status: string; key: string }) {
  const { t } = useTranslation('home')
  const { t: _ } = useTranslation()
  return <div><h1>{t('title')}</h1><p>{t(`status.${status}`)}</p>{t('common:ok')}{t('nope')}{t(key)}<Trans i18nKey="bye" /><Lazy /></div>
}
