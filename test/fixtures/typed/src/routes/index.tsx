import { Card } from '../cards'
import { dictionaries, errorText, useI18n } from '../i18n'
export const Route = createFileRoute('/')({
  head: ({ match }) => ({ title: dictionaries[match.locale as 'en' | 'ka'].home.title }),
  component: Home,
})
function Home({ kind, code }: { kind: 'a' | 'b'; code: string }) {
  const { t } = useI18n()
  const alias = t.alias
  const { two } = t.alias
  return (
    <main>
      <h1>{t.home.hi('x')}</h1>
      <p>{t.kinds[kind]}</p>
      <i>{alias.one}{two}</i>
      <b>{errorText(t, code)}</b>
      <Card />
    </main>
  )
}
