import { en } from './en'
import { ka } from './ka'
export const dictionaries = { en, ka: ka as typeof en }
export const useI18n = () => ({ locale: 'en' as 'en' | 'ka', t: dictionaries['en' as 'en' | 'ka'] })
export const errorText = (t: typeof en, code: string) => t.errors[code]
