// A stand-in for api.i18n in the tests, over a locale file's messages as core
// reads them: `{name}` placeholders filled, a plural message's form picked by
// `count` under the language's plural rules. It records every key asked for.

import type { SafelightAPI } from "./safelight";

export type Message = string | Readonly<Partial<Record<Intl.LDMLPluralRule, string>>>;

const fill = (text: string, values?: Readonly<Record<string, string | number>>): string =>
  text.replace(/\{(\w+)\}/g, (token, name: string) => (values?.[name] === undefined ? token : String(values[name])));

export function fakeI18n(language: string, messages: Readonly<Record<string, Message>>) {
  const asked = new Set<string>();
  const rules = new Intl.PluralRules(language);
  const t = (key: string, values?: Readonly<Record<string, string | number>>): string => {
    asked.add(key);
    const message = messages[key] ?? key;
    if (typeof message === "string") return fill(message, values);
    const count = Number(values?.count);
    return fill(message[rules.select(count)] ?? message.other ?? key, values);
  };
  const i18n: SafelightAPI["i18n"] = {
    t,
    useT: () => t,
    language: () => language,
    useLanguage: () => language,
    onChange: () => () => {},
  };
  return { i18n, asked };
}
