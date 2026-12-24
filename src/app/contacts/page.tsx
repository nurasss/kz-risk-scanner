import type { Metadata } from 'next';
import { getOperatorInfo } from '@/lib/operator';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Контакты и защита прав потребителей',
  description: 'Сведения о продавце, режим работы и контакты уполномоченного органа по защите прав потребителей РК.',
};

export default function ContactsPage() {
  const op = getOperatorInfo();
  return (
    <div className="container legal-page">
      <h1>Контакты</h1>
      <p>
        <strong>Полное наименование:</strong> {op.name}
      </p>
      <p>
        <strong>БИН/ИИН:</strong> {op.bin}
      </p>
      <p>
        <strong>Фактический адрес:</strong> {op.address}
      </p>
      <p>
        <strong>Телефон:</strong> {op.phone}
      </p>
      <p>
        <strong>Электронная почта:</strong> {op.email}
      </p>
      <p>
        <strong>Режим работы:</strong> {op.hours}
      </p>

      <h2>Права потребителей и куда обратиться</h2>
      <p>
        В соответствии с Законом Республики Казахстан № 274-IV «О защите прав потребителей» вы
        вправе обратиться с претензией непосредственно к продавцу, в уполномоченный орган по защите
        прав потребителей, к субъекту досудебного урегулирования споров или в суд.
      </p>
      <ul>
        <li>
          Комитет по защите прав потребителей Министерства торговли и интеграции РК:{' '}
          <a
            href="https://www.gov.kz/memleket/entities/mti"
            target="_blank"
            rel="noopener noreferrer"
          >
            gov.kz/memleket/entities/mti
          </a>
        </li>
        <li>
          Единая платформа приёма обращений граждан:{' '}
          <a href="https://eotinish.kz" target="_blank" rel="noopener noreferrer">
            eotinish.kz
          </a>
        </li>
      </ul>

      <div className="kz-block">
        <h2>Байланыс ақпараты</h2>
        <p>
          <strong>Ұйым атауы:</strong> {op.name} ({op.bin}). Мекенжайы: {op.address}. Жұмыс
          уақыты: {op.hours}.
        </p>
        <p>
          Тұтынушы құқықтары бұзылған жағдайда сатушыға, тұтынушылардың құқықтарын қорғау
          жөніндегі уәкілетті органға (eotinish.kz) немесе сотқа жүгінуге құқылы.
        </p>
      </div>
    </div>
  );
}
