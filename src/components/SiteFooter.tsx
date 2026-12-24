import Link from 'next/link';

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="container">
        <div className="footer-grid">
          <div>
            <div className="footer-title">Сканер сайтов на риски по законам РК</div>
            <p style={{ margin: '0 0 8px' }}>
              Предварительная проверка сайтов малого и среднего бизнеса Казахстана по открытым
              страницам. Не является юридическим заключением.
            </p>
            <p style={{ margin: 0, fontSize: 13 }}>
              Қазақстан Республикасының заңнамасы бойынша сайттарды алдын ала автоматты тексеру
              қызметі.
            </p>
          </div>
          <div>
            <div className="footer-title">Документы</div>
            <div className="footer-links">
              <Link href="/privacy">Политика обработки данных</Link>
              <Link href="/consent">Согласие на обработку данных</Link>
              <Link href="/terms">Условия оказания услуг (оферта)</Link>
            </div>
          </div>
          <div>
            <div className="footer-title">Контакты продавца</div>
            <div className="footer-links">
              <span>ТОО «KZ Risk Scanner» (БИН 260140000000)</span>
              <span>г. Алматы, ул. Абая, д. 10, офис 205</span>
              <span>+7 (727) 000-00-00</span>
              <span>Пн–Пт, 09:00–18:00 (время Астаны)</span>
              <Link href="/contacts">Права потребителей и куда обратиться</Link>
            </div>
          </div>
        </div>
        <div className="footer-bottom">
          <span>© 2026 Сканер рисков сайтов РК</span>
          <span>Это автоматическая предварительная проверка, а не юридическое заключение.</span>
        </div>
      </div>
    </footer>
  );
}
