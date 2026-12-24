import { ScanForm } from '@/components/ScanForm';

export default function HomePage() {
  return (
    <div className="container">
      <section className="hero">
        <div className="hero-layout">
          <div>
            <h1>Проверка сайта на возможные риски по законам Казахстана</h1>
            <p className="hero-lead">
              Введите адрес сайта — за 3 минуты получите список возможных рисков: какая статья, где
              именно на сайте, доказательство и что сделать по шагам.
            </p>
            <ul className="hero-points">
              <li>
                <span className="point-dot" aria-hidden="true" />
                <span>
                  15 проверок по трём темам: персональные данные, права потребителей, реклама
                </span>
              </li>
              <li>
                <span className="point-dot" aria-hidden="true" />
                <span>
                  Каждая найденная цитата сверяется со страницей — выдуманных выводов нет
                </span>
              </li>
              <li>
                <span className="point-dot" aria-hidden="true" />
                <span>
                  Отчёт по закрытой ссылке без индексации, с пометкой, что это предварительная
                  проверка
                </span>
              </li>
              <li>
                <span className="point-dot" aria-hidden="true" />
                <span>Стоимость предварительной автоматической проверки: 0 ₸</span>
              </li>
            </ul>
          </div>

          <ScanForm />
        </div>
      </section>

      <section className="section" id="checks">
        <h2 className="section-title">Что проверяет сканер</h2>
        <p className="section-sub">
          11 проверок выполняет код по правилам, 4 проверки — ИИ с обязательной сверкой цитаты со
          страницей.
        </p>

        <div className="grid-3">
          <div className="topic-card">
            <h3>Персональные данные (8)</h3>
            <p>
              Согласие у форм, состав согласия, лишние поля, зарубежные формы, расположение
              сервера, политика обработки, шаблоны под 152-ФЗ/GDPR и HTTPS.
            </p>
            <div className="topic-meta">Закон № 94-V, ред. с 25.08.2026</div>
          </div>

          <div className="topic-card">
            <h3>Права потребителей (5)</h3>
            <p>
              Сведения о продавце, куда жаловаться, два языка (казахский и русский), цены в тенге и
              условия покупки (оферта). Для магазинов и сайтов услуг.
            </p>
            <div className="topic-meta">Законы № 274-IV и № 544-II</div>
          </div>

          <div className="topic-card">
            <h3>Реклама (2)</h3>
            <p>
              Номер лицензии и выдавший орган (если отмечена лицензируемая деятельность), а также
              утверждения вроде «лучший» и «№ 1» без источника.
            </p>
            <div className="topic-meta">Закон «О рекламе»</div>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="card">
          <h2 className="section-title">О сервисе / Қызмет туралы</h2>
          <p style={{ margin: '0 0 10px', color: 'var(--ink-secondary)', fontSize: 15 }}>
            Сервис предназначен для малого и среднего бизнеса Казахстана с сайтом, где есть форма
            заявки, каталог или оплата. Он сообщает о возможном риске и показывает доказательство со
            страницы.
          </p>
          <p style={{ margin: 0, color: 'var(--ink-secondary)', fontSize: 15 }}>
            Қазақстандағы шағын және орта бизнеске арналған сайттарды алдын ала тексеру қызметі.
            Алдын ала тексеру құны: 0 ₸. Сайттағы өтінім формалары, каталог және тауарлар мен
            қызметтер туралы ақпарат Қазақстан Республикасының заңнамасы бойынша тексеріледі.
          </p>
        </div>
      </section>
    </div>
  );
}
