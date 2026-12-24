'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import type { SiteType } from '@/lib/types';

export function ScanForm() {
  const router = useRouter();
  const [url, setUrl] = useState('');
  const [siteType, setSiteType] = useState<SiteType>('service');
  const [isLicensed, setIsLicensed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!url.trim()) {
      setError('Введите адрес сайта.');
      return;
    }

    setLoading(true);
    try {
      const resp = await fetch('/api/scans', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url.trim(), siteType, isLicensed }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setError(data.error || 'Не удалось запустить проверку.');
        setLoading(false);
        return;
      }
      router.push(data.reportUrl || `/report/${data.reportToken}`);
    } catch {
      setError('Ошибка сети. Попробуйте ещё раз.');
      setLoading(false);
    }
  }

  return (
    <form className="card card-strong" onSubmit={handleSubmit} id="scan-form" noValidate>
      <div className="form-group">
        <label htmlFor="scan-url" className="form-label">
          Адрес сайта
        </label>
        <input
          id="scan-url"
          name="url"
          type="url"
          inputMode="url"
          className="input"
          placeholder="https://example.kz"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          disabled={loading}
          required
        />
      </div>

      <div className="form-group">
        <span className="form-label">Тип сайта</span>
        <div className="radio-grid" role="radiogroup" aria-label="Тип сайта">
          <label className={`radio-option ${siteType === 'shop' ? 'active' : ''}`}>
            <input
              type="radio"
              name="siteType"
              value="shop"
              checked={siteType === 'shop'}
              onChange={() => setSiteType('shop')}
            />
            <strong>Магазин</strong>
            <span>Каталог, корзина, оплата</span>
          </label>
          <label className={`radio-option ${siteType === 'service' ? 'active' : ''}`}>
            <input
              type="radio"
              name="siteType"
              value="service"
              checked={siteType === 'service'}
              onChange={() => setSiteType('service')}
            />
            <strong>Услуги</strong>
            <span>Заявки и описание услуг</span>
          </label>
          <label className={`radio-option ${siteType === 'card' ? 'active' : ''}`}>
            <input
              type="radio"
              name="siteType"
              value="card"
              checked={siteType === 'card'}
              onChange={() => setSiteType('card')}
            />
            <strong>Визитка</strong>
            <span>Информация о компании</span>
          </label>
        </div>
      </div>

      <div className="form-group">
        <label className="checkbox-row" htmlFor="scan-licensed">
          <input
            id="scan-licensed"
            type="checkbox"
            checked={isLicensed}
            onChange={(e) => setIsLicensed(e.target.checked)}
            disabled={loading}
          />
          <span>
            Лицензируемая деятельность (медицина, образование, финансы и т. п.) — для проверки
            РК-1
          </span>
        </label>
      </div>

      {error && (
        <div className="alert-error" role="alert" id="scan-error">
          {error}
        </div>
      )}

      <button type="submit" className="btn btn-primary btn-full" disabled={loading} id="scan-submit">
        {loading ? 'Запускаем проверку...' : 'Проверить сайт бесплатно'}
      </button>

      <div className="form-hint">
        До 15 публичных страниц, до 3 минут. Чужие формы не отправляются. Без регистрации: до 3
        проверок в сутки с одного IP.
      </div>
    </form>
  );
}
