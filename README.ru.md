# Tronergy: API и SDK для аренды энергии TRON под переводы USDT (TRC-20)

[English](README.md) | [简体中文](README.zh-CN.md) | Русский

Арендуйте энергию перед выплатой USDT или отправляйте USDT с кошелька, на котором нет TRX. Здесь лежат официальные SDK для JavaScript, Python и PHP, нода для n8n, инструменты для LangChain, [файл OpenAPI](openapi/openapi.json) и [коллекция Postman](postman/tronergy.postman_collection.json). Сайт: [tronergy.io](https://tronergy.io/ru/). Документация на русском: https://docs.tronergy.io/ru/docs/quickstart

**Сколько энергии нужно на перевод USDT в сети Трон, декабрь 2026 года.** Если у получателя уже есть USDT, перевод тратит 64 285 энергии. Если USDT у него нет, 130 285. В нашем API этому соответствуют заказы на 65 000 и 131 000. Кошелёк без энергии сжигает вместо неё 6,4285 или 13,0285 TRX: сеть берёт 100 sun за единицу. Ещё до 0,345 TRX уходит на bandwidth, то есть на трафик сети. Если на кошельке достаточно своей энергии, TRX за энергию не сгорают и мы вам не нужны. Команда `npx tron-usdt-fee АДРЕС_ПОЛУЧАТЕЛЯ` моделирует ваш перевод на публичном узле TRON, поэтому верить нам на слово не нужно.

## Узнать цену без ключа

```sh
curl "https://apiv2.tronergy.io/api/relayer_tron/public/rate?energy=65000"
```

Запрос бесплатный и ничего не заказывает. `priceTrx` показывает, сколько стоила аренда 65 000 энергии на один час в момент `quotedAt`. Bandwidth и активация адреса сюда не входят. Сравнить два объёма и посмотреть цены за последние 48 часов можно прямо в редакторе: откройте [pricing.http](examples/http-requests/pricing.http). С API-ключом доступен [полный расчёт](https://docs.tronergy.io/ru/docs/api/estimate), пополнять баланс для него не нужно.

## Заказать энергию без аккаунта, в том числе в чате с ИИ

Для одного перевода не нужны ни аккаунт, ни API-ключ, ни установка пакетов. Энергию оплачивает один платёж в TRX с вашего кошелька.

| Где | Как |
| --- | --- |
| В чате с поддержкой MCP | Подключите `https://docs.tronergy.io/mcp`, входить в аккаунт не нужно. Инструмент `create_energy_order` получает два адреса, выбирает объём и создаёт неоплаченный заказ. В ответ он даёт точную сумму, адрес для оплаты, оставшееся время и страницу оплаты. Затем `get_energy_order` сообщит, когда энергия пришла |
| В чате, который открывает веб-страницы | Все шаги есть на [docs.tronergy.io/ru/order](https://docs.tronergy.io/ru/order) |
| В браузере | `https://dash.tronergy.io/buy?lang=ru#from=SENDER&to=RECEIVER` откроет магазин на русском с заполненными адресами |
| В вашем коде | [API для заказов без аккаунта](https://docs.tronergy.io/ru/docs/guides/energy-without-account) |

`SENDER` — кошелёк, с которого уйдут USDT. На него же придёт энергия. `RECEIVER` — адрес получателя USDT. Перед оплатой сверьте адрес для TRX с тем, что показывает страница оплаты на dash.tronergy.io. Отправьте точную сумму один раз и со своего кошелька, а не с биржи. Не отправляйте USDT, пока энергия не пришла. После этого отправьте USDT в течение 50 минут. Приватный ключ и seed-фраза не нужны ни на одном шаге.

Готовый запрос для чата и все шаги: [как заказать энергию через ИИ-ассистента](https://tronergy.io/ru/order-energy-with-ai).

## Подключить к ИИ-ассистенту

Claude, ChatGPT, Cursor, VS Code и другие клиенты MCP работают с одним из двух адресов:

| Адрес | Что может ассистент |
| --- | --- |
| `https://docs.tronergy.io/mcp/account` | Вы входите в Tronergy в браузере и нажимаете Allow, API-ключ не нужен. Ассистент видит текущие цены, ваш баланс и заказы. Если вы разрешите тратить, он сможет арендовать энергию, готовить переводы USDT вам на подпись и отправлять их в сеть в пределах вашего лимита на 24 часа |
| `https://docs.tronergy.io/mcp` | Без аккаунта. Ассистент видит текущие цены и создаёт заказ, который вы оплачиваете со своего кошелька |

```sh
claude mcp add --transport http tronergy https://docs.tronergy.io/mcp/account
claude mcp login tronergy
```

Два инструмента, которые тратят предоплаченный баланс, требуют от вас максимальную цену. Приватный ключ не принимает ни один инструмент. Серверы и скрипты передают API-ключ второму адресу в заголовке `x-api-key`. Настройка и все инструменты описаны в [руководстве по MCP](https://docs.tronergy.io/ru/docs/guides/mcp). Команды установки плагина для Claude Code, Codex и Cursor есть в [английской версии](README.md#install-as-a-plugin).

## Установка

| Для чего | Команда |
| --- | --- |
| JavaScript, TypeScript | `npm install tronergy` |
| Python | `pip install tronergy` |
| PHP | `composer require tronergy/tronergy-php` |
| LangChain | `pip install langchain-tronergy` |
| n8n на своём сервере | `npm install --omit=peer --ignore-scripts n8n-nodes-tronergy` в каталоге `~/.n8n/nodes`, подробнее в [описании ноды](packages/n8n-nodes-tronergy#install) (на английском) |

`tronergy-node-sdk` в npm — наш старый пакет. Он обращается к старому API, для новых проектов не берите его.

API работает с предоплаченным балансом в TRX. Вывести деньги с баланса нельзя, поэтому пополняйте его на ту сумму, которую собираетесь потратить.

## Руководства

На русском:

- [Быстрый старт](https://docs.tronergy.io/ru/docs/quickstart)
- [Аренда энергии через API](https://docs.tronergy.io/ru/docs/guides/rent-energy)
- [Аренда энергии перед каждой выплатой](https://docs.tronergy.io/ru/docs/guides/payouts): для сервера, который уже отправляет USDT
- [Приём платежей в USDT](https://docs.tronergy.io/ru/docs/guides/usdt-deposits)
- [Заказ энергии без аккаунта](https://docs.tronergy.io/ru/docs/guides/energy-without-account)
- [Заказ энергии в чате](https://docs.tronergy.io/ru/docs/guides/order-in-chat)

На английском:

- [Tronergy как второй поставщик энергии](https://docs.tronergy.io/docs/guides/second-provider): текущий поставщик остаётся, а за одну и ту же энергию вы не платите дважды
- [Отправка USDT без TRX в вашем кошельке](https://docs.tronergy.io/docs/guides/wallet-integration): что работает в приложении, что на вашем сервере, а что у нас
- [ИИ-агент сам покупает энергию](https://docs.tronergy.io/docs/guides/ai-agent-energy): лимиты расходов заданы в вашем коде
- [Проверка кода на своём компьютере](https://docs.tronergy.io/docs/guides/test-on-your-computer): с заменой API из этого репозитория, TRX не тратятся
- [Перед запуском](https://docs.tronergy.io/docs/guides/before-you-go-live): результаты реальных доставок, список проверок и ограничения

## Что лежит в репозитории

| Каталог | Содержимое |
| --- | --- |
| [openapi](openapi) | Описание клиентского API в формате OpenAPI |
| [packages/js](packages/js) | SDK для JavaScript и TypeScript с командой `npx tronergy price` |
| [packages/python](packages/python) | SDK для Python и [пример выплаты](packages/python/examples/payout/payout.py) |
| [packages/php](packages/php) | SDK для PHP и [пример выплаты](packages/php/examples/payout/payout.php) |
| [packages/langchain-tronergy](packages/langchain-tronergy) | Инструменты LangChain: сравнивают сжигание TRX с арендой, читают только цены |
| [packages/n8n-nodes-tronergy](packages/n8n-nodes-tronergy) | Узел для n8n |
| [examples/compare-energy-cost](examples/compare-energy-cost) | Сравнение без сети: аренда, сжигание TRX или другой поставщик. API-ключ не нужен |
| [examples/http-requests](examples/http-requests) | Запросы цены и тестовый заказ для VS Code, httpYac и JetBrains |
| [examples/agent-energy](examples/agent-energy) | ИИ-агент со своим кошельком покупает энергию в пределах лимита. Демо ничего не оплачивает |
| [postman](postman) | Коллекция Postman, первая папка работает без ключа |

Остальные примеры, правки файла API, тесты и выпуск версий описаны в [английской версии](README.md#what-is-here).

## Другие наши инструменты

Код открыт, аккаунт Tronergy не нужен:

- [tron-usdt-fee](https://github.com/Tronergy/tron-usdt-fee/blob/main/README.ru.md): сколько будет стоить конкретный перевод USDT
- [tron-tx-verdict](https://github.com/Tronergy/tron-tx-verdict/blob/main/README.ru.md): окончательна ли отправленная транзакция и можно ли платить ещё раз
- [tron-error-explainer](https://github.com/Tronergy/tron-error-explainer/blob/main/README.ru.md): что означает ошибка TRON и что делать дальше
- [tron-energy-price-history](https://github.com/Tronergy/tron-energy-price-history/blob/main/README.ru.md): почасовые цены аренды 65 000 энергии в CSV
- [tron-energy-mcp](https://github.com/Tronergy/tron-energy-mcp/blob/main/README.ru.md): цена и заказ энергии из Claude, Codex и других ассистентов
- [tron-mock-node](https://github.com/Tronergy/tron-mock-node): имитация узла TRON для тестов таймаутов и сорвавшихся выплат (на английском)
- [tron-permissions](https://github.com/Tronergy/tron-permissions): чтение, сборка и проверка прав мультиподписи (на английском)

Вопросы: tronergy.io@gmail.com. Лицензия MIT. Если перевод расходится с [английской версией](README.md), верна английская.
