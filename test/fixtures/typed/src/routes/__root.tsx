import { useI18n } from '../i18n'
export const Route = createRootRoute()({ beforeLoad: () => ({ locale: 'en' }), component: Root })
function Root() {
  const { t } = useI18n()
  return <footer>{t.footer.legal}</footer>
}
