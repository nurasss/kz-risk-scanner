'use client';

import { useCallback, useEffect, useState } from 'react';
import { LeadModal } from './LeadModal';
import type { OperatorInfo } from '@/lib/operator';
import type { CheckResult, CheckStatus, OwnerAnswerValue, ScanReportResponse } from '@/lib/types';

const STATUS_LABEL: Record<CheckStatus, string> = {
  risk: 'Риск',
  clarify: 'Уточнить',
  ok: 'Проблем не видно',
  not_applicable: 'Не относится',
  cannot_verify: 'Не удалось проверить',
};

const SITE_TYPE_LABEL = {
  shop: 'Магазин / каталог',
  service: 'Сайт услуг',
  card: 'Сайт-визитка',
};

function formatKzt(value: number): string {
  return `${value.toLocaleString('ru-RU')} ₸`;
}

function CheckCard({ item }: { item: CheckResult }) {
  const showDetails = item.status === 'risk' || item.status === 'clarify';
  return (
    <article className="check-card" id={`check-${item.checkId}`}>
      <div className="check-head">
        <div className="check-title-wrap">
          <div className="check-code">
            {item.code} · {item.topicLabel} · {item.who === 'ai' ? 'ИИ + сверка' : 'Код'}
          </div>
          <h3 className="check-title">{item.title}</h3>
        </div>
        <span className={`badge badge-${item.status}`}>{STATUS_LABEL[item.status]}</span>
      </div>

      <p className="check-summary">{item.summary}</p>

      {(item.pageUrl || item.quote || item.screenshotKey || (item.pagesChecked && item.pagesChecked.length > 0)) && (
        <div className="evidence-box">
          <strong>Доказательство</strong>
          {item.pageUrl && (
            <div style={{ marginTop: 4, wordBreak: 'break-all' }}>
              Страница:{' '}
              <a href={item.pageUrl} target="_blank" rel="noopener noreferrer">
                {item.pageUrl}
              </a>
            </div>
          )}
          {item.quote && <blockquote className="evidence-quote">«{item.quote}»</blockquote>}
          {!item.quote && item.pagesChecked && item.pagesChecked.length > 0 && (
            <div style={{ marginTop: 6, color: 'var(--ink-secondary)' }}>
              Просмотрено страниц ({item.pagesChecked.length}):{' '}
              {item.pagesChecked.slice(0, 5).join(', ')}
              {item.pagesChecked.length > 5 ? ' ...' : ''}
            </div>
          )}
          {item.screenshotKey && (
            <img
              src={`/api/screenshots/${item.screenshotKey}`}
              alt={`Скриншот для проверки ${item.code}`}
              className="screenshot-thumb"
              loading="lazy"
            />
          )}
        </div>
      )}

      <div style={{ fontSize: 13, color: 'var(--ink-secondary)', marginBottom: showDetails ? 10 : 0 }}>
        Норма:{' '}
        <a href={item.lawUrl} target="_blank" rel="noopener noreferrer">
          {item.norm}
        </a>{' '}
        · редакция: {item.editionDate}
      </div>

      {showDetails && item.steps.length > 0 && (
        <div style={{ marginTop: 8 }}>
          <div style={{ fontSize: 13, fontWeight: 600 }}>Что сделать по шагам:</div>
          <ol className="steps-list">
            {item.steps.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
        </div>
      )}

      {showDetails && item.fineInfo && item.fineInfo.confirmedByLawyer && (
        <div className="fine-box">
          <strong>Возможный штраф ({item.fineInfo.article})</strong> — при МРП{' '}
          {formatKzt(item.fineInfo.mrpUsed)} ({item.fineInfo.mrpYear} г.): малый бизнес{' '}
          {formatKzt(item.fineInfo.smallKzt)}, средний {formatKzt(item.fineInfo.mediumKzt)},
          крупный {formatKzt(item.fineInfo.largeKzt)}.
        </div>
      )}
    </article>
  );
}

export function ReportView({
  initialReport,
  operator,
}: {
  initialReport: ScanReportResponse;
  operator: OperatorInfo;
}) {
  const [report, setReport] = useState<ScanReportResponse>(initialReport);
  const [leadOpen, setLeadOpen] = useState(false);
  const [draftAnswers, setDraftAnswers] = useState<Record<string, OwnerAnswerValue>>(() => {
    const init: Record<string, OwnerAnswerValue> = {};
    for (const q of initialReport.ownerQuestions) {
      if (q.answer) init[q.id] = q.answer;
    }
    return init;
  });
  const [savingAnswers, setSavingAnswers] = useState(false);
  const [answersSavedMsg, setAnswersSavedMsg] = useState<string | null>(null);

  const pollReport = useCallback(async () => {
    try {
      const resp = await fetch(`/api/scans/${report.reportToken}`, { cache: 'no-store' });
      if (!resp.ok) return;
      const fresh = (await resp.json()) as ScanReportResponse;
      setReport(fresh);
    } catch {
      // retry on next tick
    }
  }, [report.reportToken]);

  useEffect(() => {
    if (report.status !== 'queued' && report.status !== 'running') return;
    const timer = setInterval(pollReport, 2500);
    return () => clearInterval(timer);
  }, [report.status, pollReport]);

  async function saveAnswers() {
    const payload = Object.entries(draftAnswers).map(([questionId, answer]) => ({
      questionId,
      answer,
    }));
    if (payload.length === 0) return;

    setSavingAnswers(true);
    setAnswersSavedMsg(null);
    try {
      const resp = await fetch(`/api/scans/${report.reportToken}/answers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answers: payload }),
      });
      if (resp.ok) {
        const updated = (await resp.json()) as ScanReportResponse;
        setReport(updated);
        setAnswersSavedMsg('Ответы сохранены. Пункты «Уточнить» добавлены ниже.');
      }
    } finally {
      setSavingAnswers(false);
    }
  }

  const counts = {
    risk: report.results.filter((r) => r.status === 'risk').length,
    clarify: report.results.filter((r) => r.status === 'clarify').length,
    ok: report.results.filter((r) => r.status === 'ok').length,
    not_applicable: report.results.filter((r) => r.status === 'not_applicable').length,
    cannot_verify: report.results.filter((r) => r.status === 'cannot_verify').length,
  };

  return (
    <div className="container" style={{ paddingTop: 32 }}>
      <div className="disclaimer-bar" role="note" id="report-disclaimer">
        <strong>Важно:</strong> {report.disclaimer} Отчёт доступен только по этой закрытой ссылке
        и скрыт от поисковых систем. Общая сумма штрафов не рассчитывается.
      </div>

      <div className="report-header">
        <div>
          <h1>{report.url}</h1>
          <div className="report-meta">
            <span>Тип: {SITE_TYPE_LABEL[report.siteType]}</span>
            <span>Версия правил: {report.rulesVersion}</span>
            <span>МРП: {formatKzt(report.mrpUsed)} ({report.mrpYear} г.)</span>
            <span>Просмотрено страниц: {report.pagesVisited.length}</span>
          </div>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setLeadOpen(true)}
          id="btn-fix-turnkey"
        >
          Исправить под ключ
        </button>
      </div>

      {(report.status === 'queued' || report.status === 'running') && (
        <div className="card" style={{ marginBottom: 28 }} id="scan-progress-card">
          <h2 style={{ margin: '0 0 6px', fontSize: 19 }}>
            {report.status === 'queued' ? 'Проверка в очереди...' : 'Идёт проверка сайта...'}
          </h2>
          <p style={{ margin: 0, fontSize: 14, color: 'var(--ink-secondary)' }}>
            Сканер открывает страницы настоящим браузером, не отправляет формы и сверяет найденные
            цитаты со страницей. Обычно это занимает до 3 минут.
          </p>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${Math.max(8, report.progress)}%` }} />
          </div>
          <div style={{ fontSize: 13, color: 'var(--ink-muted)' }}>Прогресс: {report.progress}%</div>
        </div>
      )}

      {report.status === 'failed' && (
        <div className="alert-error" style={{ marginBottom: 28 }}>
          Не удалось завершить проверку: {report.errorMessage || 'неизвестная ошибка'}.
        </div>
      )}

      {report.status === 'completed' && (
        <>
          <div className="summary-strip" aria-label="Сводка по статусам">
            <div className="summary-stat">
              <div className="num" style={{ color: 'var(--risk-ink)' }}>{counts.risk}</div>
              <div className="lbl">Риск</div>
            </div>
            <div className="summary-stat">
              <div className="num" style={{ color: 'var(--clarify-ink)' }}>{counts.clarify}</div>
              <div className="lbl">Уточнить</div>
            </div>
            <div className="summary-stat">
              <div className="num" style={{ color: 'var(--ok-ink)' }}>{counts.ok}</div>
              <div className="lbl">Проблем не видно</div>
            </div>
            <div className="summary-stat">
              <div className="num">{counts.not_applicable}</div>
              <div className="lbl">Не относится</div>
            </div>
            <div className="summary-stat">
              <div className="num">{counts.cannot_verify}</div>
              <div className="lbl">Не удалось проверить</div>
            </div>
          </div>

          {report.topThree.length > 0 && (
            <section style={{ marginBottom: 36 }} id="top-three-section">
              <h2 className="section-title">3 самых важных пункта</h2>
              <p className="section-sub">
                Начните исправления с этих пунктов — здесь виден наибольший риск или неясность.
              </p>
              {report.topThree.map((item) => (
                <CheckCard key={`top-${item.checkId}`} item={item} />
              ))}
            </section>
          )}

          <section style={{ marginBottom: 36 }} id="all-checks-section">
            <h2 className="section-title">Все 15 проверок</h2>
            <p className="section-sub">
              11 проверок выполняет код по правилам, 4 проверки — ИИ со строгой сверкой цитаты со
              страницей.
            </p>
            {report.results.map((item) => (
              <CheckCard key={item.checkId} item={item} />
            ))}
          </section>

          <section className="card" style={{ marginBottom: 36 }} id="owner-questions-section">
            <h2 className="section-title">6 вопросов владельцу</h2>
            <p className="section-sub">
              Снаружи не видно, где хранится база и какие документы утверждены. Ответ «нет» или «не
              знаю» добавит отдельный пункт «Уточнить» с пометкой «со слов владельца».
            </p>

            {report.ownerQuestions.map((q) => (
              <div className="question-row" key={q.id}>
                <div className="question-text">
                  {q.order}. {q.question}
                  <span className="question-norm">({q.norm})</span>
                </div>
                <div className="answer-buttons">
                  {(
                    [
                      ['yes', 'Да'],
                      ['no', 'Нет'],
                      ['unknown', 'Не знаю'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className={`answer-btn ${draftAnswers[q.id] === val ? 'active' : ''}`}
                      onClick={() => setDraftAnswers((prev) => ({ ...prev, [q.id]: val }))}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            ))}

            <div style={{ marginTop: 18, display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={saveAnswers}
                disabled={savingAnswers}
                id="save-answers-btn"
              >
                {savingAnswers ? 'Сохраняем...' : 'Сохранить ответы'}
              </button>
              {answersSavedMsg && (
                <span style={{ fontSize: 13, color: 'var(--ok-ink)' }}>{answersSavedMsg}</span>
              )}
            </div>
          </section>

          {report.ownerFindings.length > 0 && (
            <section style={{ marginBottom: 36 }} id="owner-findings-section">
              <h2 className="section-title">Пункты «со слов владельца»</h2>
              <p className="section-sub">
                Сервис не может проверить эти сведения снаружи, поэтому они вынесены отдельно.
              </p>
              {report.ownerFindings.map((f) => (
                <article className="check-card" key={f.questionId}>
                  <div className="check-head">
                    <div className="check-title-wrap">
                      <div className="check-code">Вопрос {f.order} · Со слов владельца</div>
                      <h3 className="check-title">{f.question}</h3>
                    </div>
                    <span className="badge badge-clarify">Уточнить</span>
                  </div>
                  <p className="check-summary">{f.summary}</p>
                  <div style={{ fontSize: 13, color: 'var(--ink-secondary)', marginBottom: 8 }}>
                    Норма:{' '}
                    <a href={f.lawUrl} target="_blank" rel="noopener noreferrer">
                      {f.norm}
                    </a>{' '}
                    · редакция: {f.editionDate}
                  </div>
                  <ol className="steps-list">
                    {f.steps.map((s, idx) => (
                      <li key={idx}>{s}</li>
                    ))}
                  </ol>
                </article>
              ))}
            </section>
          )}

          <section className="grid-2" style={{ marginBottom: 36 }}>
            <div className="card">
              <h2 style={{ margin: '0 0 8px', fontSize: 18 }}>Найденные трекеры (справочно)</h2>
              <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--ink-secondary)' }}>
                Показываются без статуса: прямой обязанности ставить cookie-баннер в изученных
                нормах РК не нашлось.
              </p>
              {report.trackersFound.length === 0 ? (
                <div style={{ fontSize: 14, color: 'var(--ink-muted)' }}>Трекеры не обнаружены.</div>
              ) : (
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 14 }}>
                  {report.trackersFound.map((t) => (
                    <li key={t.name}>
                      {t.name} <span style={{ color: 'var(--ink-muted)' }}>({t.category})</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="card">
              <h2 style={{ margin: '0 0 8px', fontSize: 18 }}>
                Просмотренные страницы ({report.pagesVisited.length})
              </h2>
              {report.pagesVisited.length === 0 ? (
                <div style={{ fontSize: 14, color: 'var(--ink-muted)' }}>Нет данных.</div>
              ) : (
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, wordBreak: 'break-all' }}>
                  {report.pagesVisited.map((u) => (
                    <li key={u} style={{ marginBottom: 4 }}>
                      <a href={u} target="_blank" rel="noopener noreferrer">
                        {u}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          <section className="card" style={{ marginBottom: 32 }}>
            <h2 style={{ margin: '0 0 10px', fontSize: 18 }}>Чего сервис не проверяет и почему</h2>
            <div className="grid-2">
              {report.notCheckedInfo.map((info) => (
                <div key={info.topic} style={{ fontSize: 14 }}>
                  <strong>{info.topic}</strong>
                  <p style={{ margin: '4px 0 0', color: 'var(--ink-secondary)' }}>{info.reason}</p>
                </div>
              ))}
            </div>
          </section>
        </>
      )}

      {leadOpen && (
        <LeadModal
          reportToken={report.reportToken}
          operator={operator}
          onClose={() => setLeadOpen(false)}
        />
      )}
    </div>
  );
}
