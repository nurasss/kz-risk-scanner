export interface OperatorInfo {
  name: string;
  bin: string;
  address: string;
  phone: string;
  email: string;
  hours: string;
}

/**
 * Реквизиты оператора сервиса. Задаются через переменные окружения перед публикацией.
 * Значения по умолчанию — явные заглушки, а не выдуманные данные.
 */
export function getOperatorInfo(): OperatorInfo {
  return {
    name: process.env.OPERATOR_NAME?.trim() || '[УКАЗАТЬ НАИМЕНОВАНИЕ ТОО/ИП]',
    bin: process.env.OPERATOR_BIN?.trim() || '[УКАЗАТЬ БИН/ИИН]',
    address: process.env.OPERATOR_ADDRESS?.trim() || '[УКАЗАТЬ ФАКТИЧЕСКИЙ АДРЕС В РК]',
    phone: process.env.OPERATOR_PHONE?.trim() || '[УКАЗАТЬ ТЕЛЕФОН]',
    email: process.env.OPERATOR_EMAIL?.trim() || '[УКАЗАТЬ EMAIL]',
    hours: process.env.OPERATOR_HOURS?.trim() || '[УКАЗАТЬ РЕЖИМ РАБОТЫ]',
  };
}
