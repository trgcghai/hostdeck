import { useCallback } from "react";
import { useAppStore } from "../stores/appStore";

import { translate, type TranslationValues } from "./translations";
export { translate, type Lang } from "./translations";

export function useT() {
  const lang = useAppStore((s) => s.lang);
  const setLang = useAppStore((s) => s.setLang);
  const t = useCallback((key: string, values?: TranslationValues) => translate(lang, key, values), [lang]);
  return { t, lang, setLang };
}
