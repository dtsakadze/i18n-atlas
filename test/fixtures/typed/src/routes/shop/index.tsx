import { useI18n } from '../../i18n'
export const Route = createFileRoute('/shop/')({ component: Shop })
function Shop() {
  const { t } = useI18n()
  return <ul>{t.days.map((d) => <li>{d}</li>)}<li>{t.count(2)}</li><li>{t.brand}</li></ul>
}
