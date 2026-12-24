import Link from 'next/link';
import { getOperatorInfo } from '@/lib/operator';

export function SiteFooter() {
  const op = getOperatorInfo();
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
              <span>{op.name} ({op.bin})</span>
              <span>{op.address}</span>
              <span>{op.phone}</span>
              <span>{op.hours}</span>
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
