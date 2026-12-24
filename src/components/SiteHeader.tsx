import Link from 'next/link';

export function SiteHeader() {
  return (
    <header className="site-header">
      <div className="container header-inner">
        <Link href="/" className="brand" id="nav-brand">
          <span className="brand-mark">KZ</span>
          <span>Сканер рисков сайтов</span>
        </Link>
        <nav className="nav-links" aria-label="Основная навигация">
          <Link href="/#checks" id="nav-checks">
            15 проверок
          </Link>
          <Link href="/terms" id="nav-terms">
            Условия
          </Link>
          <Link href="/privacy" id="nav-privacy">
            Политика
          </Link>
          <Link href="/contacts" id="nav-contacts">
            Контакты
          </Link>
        </nav>
      </div>
    </header>
  );
}
