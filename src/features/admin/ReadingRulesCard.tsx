import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ListChecks } from "lucide-react";
import { fetchLatestReadingRulesScorecard } from "../../shared/api";
import { useLocale } from "../../shared/shell/LocaleContext";
import type { ReadingRulesScorecard } from "../../shared/types";
import { Button } from "../../shared/ui/Button";
import { Card, CardHeader } from "../../shared/ui/Card";
import {
  aspectRows,
  change,
  languageRows,
  missKey,
  readingKey,
  reversedMisses,
  weakGroups,
} from "./lib/readingRulesCard";

function when(iso: string, locale: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString(locale === "en" ? "en-GB" : "tr-TR");
}

/** Newest scorecard of the slice-reading rules on the synthetic sentence set (scripts/reading_rules_eval.py). */
export function ReadingRulesCard() {
  const { t, locale } = useLocale();
  // undefined = loading, null = no scorecard yet
  const [data, setData] = useState<ReadingRulesScorecard | null | undefined>(
    undefined,
  );
  const [failed, setFailed] = useState(false);
  const load = useCallback((signal?: AbortSignal) => {
    setFailed(false);
    fetchLatestReadingRulesScorecard(signal)
      .then((d) => !signal?.aborted && setData(d))
      .catch(() => !signal?.aborted && setFailed(true)); // what was shown stays, with the alert above it
  }, []);
  useEffect(() => {
    const ac = new AbortController();
    load(ac.signal);
    return () => ac.abort();
  }, [load]);

  const reading = (r: string) => {
    const key = readingKey(r);
    return key ? t(`readingRules.reading.${key}`) : r;
  };
  const delta = data ? change(data) : null;
  const reversed = data ? reversedMisses(data.misses) : [];
  const others = data ? data.misses.filter((m) => m.outcome !== "reversed") : [];

  return (
    <div data-testid="reading-rules">
      <Card className="mb-8">
        <CardHeader
          title={t("readingRules.title")}
          subtitle={t("readingRules.subtitle")}
          icon={<ListChecks className="h-5 w-5" />}
        />
        <div className="space-y-4 px-5 pb-5 text-sm">
          <p className="flex items-start gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{" "}
            {t("readingRules.note")}
          </p>
          {failed ? (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-3 text-rose-800"
            >
              {t("readingRules.failed")}
              <Button size="sm" variant="secondary" onClick={() => load()}>
                {t("common.retry")}
              </Button>
            </div>
          ) : null}
          {data === undefined ? null : !data ? (
            <p className="text-slate-500">{t("readingRules.empty")}</p>
          ) : (
            <>
              <p className="text-xs text-slate-600">
                {t("readingRules.meta", {
                  when: when(data.latest.created_at, locale),
                  sentences: data.sentences,
                  allRight: data.sentences_all_right,
                })}
                {delta ? (
                  <>
                    {" · "}
                    {t("readingRules.change", {
                      points: `${delta.points > 0 ? "+" : ""}${delta.points}`,
                      before: delta.reversedBefore,
                      now: delta.reversedNow,
                    })}
                  </>
                ) : null}
              </p>
              <div className="overflow-x-auto">
                <table
                  className="w-full text-sm"
                  aria-label={t("readingRules.title")}
                >
                  <thead className="bg-slate-50 text-left text-xs text-slate-500">
                    <tr>
                      <th className="px-2 py-2">{t("readingRules.col.aspect")}</th>
                      <th className="px-2 py-2">{t("readingRules.col.right")}</th>
                      <th className="px-2 py-2">{t("readingRules.col.reversed")}</th>
                      <th className="px-2 py-2">{t("readingRules.col.missed")}</th>
                      <th className="px-2 py-2">{t("readingRules.col.invented")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {aspectRows(data).map((r) => (
                      <tr key={r.aspect}>
                        <td className="px-2 py-2 font-medium text-navy-900">
                          {t(`readingRules.aspect.${r.aspect}`)}
                        </td>
                        <td className="px-2 py-2 tabular-nums">
                          {r.right}/{r.sentences}{" "}
                          <span className="text-slate-500">(%{r.percent})</span>
                        </td>
                        <td
                          className={`px-2 py-2 tabular-nums ${r.reversed ? "bg-rose-50 font-semibold text-rose-900" : "text-emerald-800"}`}
                        >
                          {r.reversed}
                        </td>
                        <td className="px-2 py-2 tabular-nums">{r.missed}</td>
                        <td className="px-2 py-2 tabular-nums">{r.invented}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {languageRows(data).length ? (
                <ul className="flex flex-wrap gap-2 text-xs" aria-label={t("readingRules.languages")}>
                  {languageRows(data).map((l) => (
                    <li
                      key={l.language}
                      className={`rounded-full px-2.5 py-1 ${l.reversed ? "bg-rose-50 text-rose-900" : "bg-slate-100 text-slate-700"}`}
                    >
                      {t("readingRules.languageLine", {
                        language: t(`readingRules.language.${l.language}`),
                        sentences: l.sentences,
                        right: l.right,
                        readings: l.readings,
                        percent: l.percent,
                        reversed: l.reversed,
                      })}
                    </li>
                  ))}
                </ul>
              ) : null}
              {reversed.length === 0 ? (
                <p className="text-xs font-medium text-emerald-800">
                  {t("readingRules.noReversed")}
                </p>
              ) : (
                <div>
                  <p className="text-xs font-semibold text-rose-900">
                    {t("readingRules.reversedTitle")}
                  </p>
                  <ul className="mt-1 space-y-1 text-xs">
                    {reversed.map((m) => (
                      <li key={missKey(m)} className="rounded bg-rose-50 px-2 py-1 text-rose-900">
                        “{m.text}” —{" "}
                        {t("readingRules.missLine", {
                          aspect: t(`readingRules.aspect.${m.aspect}`),
                          expected: reading(m.expected),
                          got: reading(m.got),
                        })}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {weakGroups(data.groups).length ? (
                <div>
                  <p className="text-xs font-semibold text-slate-700">
                    {t("readingRules.weakGroups")}
                  </p>
                  <ul className="mt-1 flex flex-wrap gap-2 text-xs">
                    {weakGroups(data.groups).map((g) => (
                      <li key={g.group} className="rounded-full bg-amber-50 px-2.5 py-1 text-amber-900">
                        {t("readingRules.groupLine", {
                          group: g.group,
                          wrong: g.wrong_sentences,
                          sentences: g.sentences,
                        })}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {others.length ? (
                <details className="text-xs">
                  <summary className="cursor-pointer font-semibold text-slate-700">
                    {t("readingRules.misses", {
                      shown: data.misses.length,
                      total: data.misses_total,
                    })}
                  </summary>
                  <ul className="mt-2 space-y-1">
                    {others.map((m) => (
                      <li key={missKey(m)} className="text-slate-700">
                        <span className="text-slate-500">
                          [{t(`readingRules.outcome.${m.outcome}`)}]
                        </span>{" "}
                        “{m.text}” —{" "}
                        {t("readingRules.missLine", {
                          aspect: t(`readingRules.aspect.${m.aspect}`),
                          expected: reading(m.expected),
                          got: reading(m.got),
                        })}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </>
          )}
        </div>
      </Card>
    </div>
  );
}
