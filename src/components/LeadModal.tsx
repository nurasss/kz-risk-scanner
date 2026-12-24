'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import type { OperatorInfo } from '@/lib/operator';

export function LeadModal({
  reportToken,
  operator,
  onClose,
}: {
  reportToken: string;
  operator: OperatorInfo;
  onClose: () => void;
}) {
  const consentText = `Я даю согласие ${operator.name} (${operator.bin}) на сбор и обработку моих персональных данных (имя и контакт для связи) с целью обратной связи по заявке «Исправить под ключ» сроком до 1 года с возможностью отзыва в любой момент.`;
  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const [consentAccepted, setConsentAccepted] = useState(false); // Галочка НЕ стоит заранее
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!consentAccepted) {
      setError('Пожалуйста, отметьте согласие на обработку персональных данных.');
      return;
    }

    setSubmitting(true);
    try {
      const resp = await fetch('/api/leads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportToken,
          name: name.trim(),
          contact: contact.trim(),
          consentAccepted,
          consentText,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setError(data.error || 'Не удалось отправить заявку.');
        setSubmitting(false);
        return;
      }
      setSuccess(data.message || 'Заявка отправлена.');
    } catch {
      setError('Ошибка сети. Попробуйте ещё раз.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="lead-modal-title">
      <div className="modal-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <h2 id="lead-modal-title" style={{ margin: 0, fontSize: 20 }}>
            Исправить под ключ
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть окно"
            style={{
              background: 'none',
              border: 'none',
              fontSize: 22,
              cursor: 'pointer',
              color: 'var(--ink-muted)',
              padding: '0 4px',
            }}
          >
            ×
          </button>
        </div>

        {success ? (
          <div>
            <div className="alert-info" style={{ marginBottom: 16 }}>
              {success}
            </div>
            <button type="button" className="btn btn-primary btn-full" onClick={onClose}>
              Вернуться к отчёту
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} id="lead-form">
            <p style={{ margin: '0 0 16px', fontSize: 14, color: 'var(--ink-secondary)' }}>
              Оставьте контакт — мы свяжемся лично по вашему отчёту, без массовых рассылок.
            </p>

            <div className="form-group">
              <label htmlFor="lead-name" className="form-label">
                Ваше имя
              </label>
              <input
                id="lead-name"
                type="text"
                className="input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                minLength={2}
                placeholder="Например, Айдар"
              />
            </div>

            <div className="form-group">
              <label htmlFor="lead-contact" className="form-label">
                Телефон, WhatsApp, Telegram или email
              </label>
              <input
                id="lead-contact"
                type="text"
                className="input"
                value={contact}
                onChange={(e) => setContact(e.target.value)}
                required
                minLength={5}
                placeholder="+7 700 000 00 00"
              />
            </div>

            <div className="form-group">
              <label className="checkbox-row" htmlFor="lead-consent">
                <input
                  id="lead-consent"
                  type="checkbox"
                  checked={consentAccepted}
                  onChange={(e) => setConsentAccepted(e.target.checked)}
                />
                <span>
                  {consentText}{' '}
                  <Link href="/consent" target="_blank">
                    Текст согласия
                  </Link>{' '}
                  и{' '}
                  <Link href="/privacy" target="_blank">
                    Политика обработки данных
                  </Link>
                  .
                </span>
              </label>
            </div>

            {error && (
              <div className="alert-error" role="alert">
                {error}
              </div>
            )}

            <button
              type="submit"
              className="btn btn-primary btn-full"
              disabled={submitting || !consentAccepted}
              id="lead-submit"
            >
              {submitting ? 'Отправляем...' : 'Отправить заявку'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
