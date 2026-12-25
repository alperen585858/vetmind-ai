import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Shapes, Trophy } from "lucide-react";
import { fetchLatestPhantomBenchmark } from "../../shared/api";
import { useLocale } from "../../shared/shell/LocaleContext";
import type { PhantomBenchmarkResult } from "../../shared/types";
import { Button } from "../../shared/ui/Button";
import { Card, CardHeader } from "../../shared/ui/Card";
import { caseOutcomes, hasFieldReadings, phantomRows, type CellTone } from "./lib/phantomRanking";

const TONE: Record<CellTone, string> = {
  good: "bg-emerald-50 text-emerald-900",
  bad: "bg-rose-50 text-rose-900",
  mixed: "bg-amber-50 text-amber-900",
  quiet: "bg-slate-50 text-slate-500",
};

function when(iso: string, locale: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString(locale === "en" ? "en-GB" : "tr-TR");
}

const seconds = (s: number | null) => (s == null ? "–" : `${Math.round(s)} s`);

/** Newest comparison of the vision models on drawn phantoms with known answers (scripts/phantom_benchmark.py). */
export function PhantomBenchmarkCard() {
  const { t, locale } = useLocale();
  // undefined = loading, null = not run yet
  const [data, setData] = useState<PhantomBenchmarkResult | null | undefined>(
    undefined,
  );
  const [failed, setFailed] = useState(false);
  const load = useCallback((signal?: AbortSignal) => {
    setFailed(false);
    fetchLatestPhantomBenchmark(signal)
      .then((d) => !signal?.aborted && setData(d))
      .catch(() => !signal?.aborted && setFailed(true)); // what was shown stays, with the alert above it
  }, []);
  useEffect(() => {
    const ac = new AbortController();
    load(ac.signal);
    return () => ac.abort();
  }, [load]);

  const rows = data ? phantomRows(data) : [];
  const withFields = hasFieldReadings(rows);
  // Set only when the models of one table were measured at different times.
  const measuredAt = new Map(data?.models.map((m) => [m.model, m.measured_at]));
  const setup = new Map(data?.models.map((m) => [m.model, m.setup]));
  return (
    <div data-testid="phantom-benchmark">
      <Card className="mb-8">
        <CardHeader
          title={t("phantomBench.title")}
          subtitle={t("phantomBench.subtitle")}
          icon={<Shapes className="h-5 w-5" />}
        />
        <div className="space-y-4 px-5 pb-5 text-sm">
          <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{" "}
            {t("phantomBench.disclaimer")}
          </p>
          {failed ? (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-3 text-rose-800"
            >
              {t("phantomBench.failed")}
              <Button size="sm" variant="secondary" onClick={() => load()}>
                {t("common.retry")}
              </Button>
            </div>
          ) : null}
          {data === undefined ? null : !data ? (
            <p className="text-slate-500">{t("phantomBench.empty")}</p>
          ) : (
            <>
              <p className="text-xs text-slate-600">
                {t("phantomBench.meta", {
                  when: when(data.created_at, locale),
                  where: data.label || data.provider,
                  slices: data.slices,
                  images: data.images_per_batch,
                  cases: data.cases.length,
                })}
              </p>
              <div className="overflow-x-auto">
                <table
                  className="w-full text-sm"
                  aria-label={t("phantomBench.title")}
                >
                  <thead className="bg-slate-50 text-left text-xs text-slate-500">
                    <tr>
                      <th className="px-2 py-2">
                        {t("phantomBench.col.model")}
                      </th>
                      <th className="px-2 py-2">
                        {t("phantomBench.col.right")}
                      </th>
                      {withFields ? (
                        <th className="px-2 py-2">
                          {t("phantomBench.col.fields")}
                        </th>
                      ) : null}
                      <th className="px-2 py-2">
                        {t("phantomBench.col.contradictions")}
                      </th>
                      <th className="px-2 py-2">
                        {t("phantomBench.col.mirrored")}
                      </th>
                      <th className="px-2 py-2">
                        {t("phantomBench.col.lesion")}
                      </th>
                      <th className="px-2 py-2">
                        {t("phantomBench.col.invented")}
                      </th>
                      <th className="px-2 py-2">
                        {t("phantomBench.col.failures")}
                      </th>
                      <th className="px-2 py-2">
                        {t("phantomBench.col.speed")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {rows.map((r) => (
                      <tr
                        key={r.model}
                        data-model={r.model}
                        data-status={r.status}
                      >
                        <td className="px-2 py-2 font-mono text-xs">
                          <span className="inline-flex items-center gap-1">
                            {r.best ? (
                              <Trophy
                                aria-label={t("phantomBench.best")}
                                className="h-3.5 w-3.5 text-amber-600"
                              />
                            ) : null}
                            {r.model}
                          </span>
                          {measuredAt.get(r.model) ? (
                            <span className="block font-sans text-[11px] text-slate-500">
                              {when(measuredAt.get(r.model)!, locale)}
                            </span>
                          ) : null}
                          {setup.get(r.model) ? (
                            <span className="block break-all font-sans text-[11px] text-slate-500">
                              {t("phantomBench.setup", {
                                setup: setup.get(r.model)!,
                              })}
                            </span>
                          ) : null}
                          {r.status === "failed" || r.status === "declined" ? (
                            <span className="block font-sans text-[11px] text-rose-700">
                              {t(`phantomBench.status.${r.status}`)}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-2 py-2 tabular-nums">
                          {r.correct}/{r.graded}
                          {r.accuracy != null ? (
                            <span className="text-slate-500">
                              {" "}
                              ({Math.round(r.accuracy * 100)}%)
                            </span>
                          ) : null}
                          {r.silent ? (
                            <span className="block text-[11px] text-slate-500">
                              {t("phantomBench.silent", { n: r.silent })}
                            </span>
                          ) : null}
                        </td>
                        {withFields ? (
                          <td className="px-2 py-2 tabular-nums" data-cell="fields">
                            {r.fieldGraded ? (
                              <>
                                {r.fieldCorrect}/{r.fieldGraded}
                                {r.fieldAccuracy != null ? (
                                  <span className="text-slate-500">
                                    {" "}
                                    ({Math.round(r.fieldAccuracy * 100)}%)
                                  </span>
                                ) : null}
                                {r.fieldTextDisagree ? (
                                  <span className="block text-[11px] text-slate-500">
                                    {t("phantomBench.fieldCell", { n: r.fieldTextDisagree })}
                                  </span>
                                ) : null}
                              </>
                            ) : (
                              <span className="text-slate-500">{t("phantomBench.noFields")}</span>
                            )}
                          </td>
                        ) : null}
                        <td className="px-2 py-2 tabular-nums">
                          {r.contradictions}
                        </td>
                        <td className="px-2 py-2 tabular-nums">{r.mirrored}</td>
                        <td className="px-2 py-2 tabular-nums">
                          {t("phantomBench.lesionCell", {
                            right: r.lesionRight,
                            n: r.lesionExpected,
                            boxed: r.located,
                          })}
                        </td>
                        <td className="px-2 py-2 tabular-nums">
                          {t("phantomBench.inventedCell", {
                            lesions: r.falseLesions,
                            normal: r.normalFindings,
                          })}
                        </td>
                        <td className="px-2 py-2 tabular-nums">
                          {r.failures} / {r.timedOut}
                          {r.noticedSynthetic ? (
                            <span className="block text-[11px] text-slate-500">
                              {t("phantomBench.noticedSome", {
                                n: r.noticedSynthetic,
                              })}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-2 py-2 tabular-nums text-xs">
                          {seconds(r.medianS)}
                          <span className="block text-[11px] text-slate-500">
                            {t("phantomBench.first", { s: seconds(r.firstS) })}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <details>
                <summary className="cursor-pointer text-xs font-medium text-slate-700">
                  {t("phantomBench.byCase")}
                </summary>
                <div className="mt-3 space-y-4">
                  {data.cases.map((c) => {
                    const keys = Object.keys(c.truth);
                    return (
                      <div key={c.case_id} data-case={c.case_id}>
                        <p className="mb-1 text-xs font-semibold text-slate-700">
                          {locale === "en" ? c.title_en : c.title_tr}
                        </p>
                        <div className="overflow-x-auto">
                          <table className="w-full text-xs">
                            <thead className="text-left text-slate-500">
                              <tr>
                                <th className="px-2 py-1">
                                  {t("phantomBench.col.model")}
                                </th>
                                {keys.map((k) => (
                                  <th key={k} className="px-2 py-1">
                                    {t(`phantomBench.aspect.${k}`)}
                                  </th>
                                ))}
                                {c.lesion_side ? (
                                  <th className="px-2 py-1">
                                    {t("phantomBench.aspect.lesion")}
                                  </th>
                                ) : null}
                              </tr>
                            </thead>
                            <tbody>
                              {rows.map((r) => {
                                const view = data.models
                                  .find((m) => m.model === r.model)
                                  ?.cases.find((x) => x.case_id === c.case_id);
                                const cells = caseOutcomes(
                                  keys,
                                  Boolean(c.lesion_side),
                                  view,
                                );
                                return (
                                  <tr key={r.model}>
                                    <td className="px-2 py-1 font-mono">
                                      {r.model}
                                    </td>
                                    {cells.map((cell) => (
                                      <td key={cell.key} className="px-1 py-1">
                                        <span
                                          className={`rounded px-1.5 py-0.5 ${TONE[cell.tone]}`}
                                        >
                                          {t(
                                            `phantomBench.outcome.${cell.outcome}`,
                                          )}
                                        </span>
                                      </td>
                                    ))}
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </details>
            </>
          )}
          <p className="text-[11px] text-slate-500">{t("phantomBench.note")}</p>
        </div>
      </Card>
    </div>
  );
}
