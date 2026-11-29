# Проверка десяти сбоев LifeOS на Windows

На 25 ноября 2026 года все семь операций API Агаты доступны в локальной
проверке Windows с тестовым профилем. Исследованы исходники ветки
`codex/agata-read-api`, commit `7d73f7b2ff1d17cd7ea3da4a9e81effbb9290881`,
Node.js 24.14.0, pnpm 9.15.0, Vitest 4.1.12. Потребности менять исполняемый
код Агаты или LifeOS из-за этих десяти сбоев не обнаружено.

## Десять тестов из первого прогона

В таблице приведены имена Vitest без названия группы. Коды A–D связывают
каждую строку с наблюдением и влиянием на запуск под таблицей.

| Файл в исходной сборке | Точное имя теста | Причина |
| --- | --- | --- |
| `apps/bot/src/chatgpt-plan-auth.test.ts:442` | persists a newly issued registration before an unsuccessful exchange without claiming identity | A |
| `apps/bot/src/chatgpt-plan-auth.test.ts:510` | persists a private stable host and enforces one refresh/save lock across processes | A |
| `apps/bot/src/chatgpt-plan-auth.test.ts:530` | imports protected credentials for the same owner and preserves the VM host ID | A |
| `apps/bot/src/chatgpt-plan-auth.test.ts:560` | rejects broad permissions and symlinked private state | B |
| `apps/bot/src/daily-life-routes.test.ts:543` | passes real stored sleep/recovery into both views and excludes health warnings from private delivery | C |
| `apps/bot/src/telegram/local-voice.integration.test.ts:383` | refuses another caller's confirmation while preserving the owner's button | C |
| `apps/bot/src/telegram/local-voice.integration.test.ts:395` | rechecks active authorization at confirmation | C |
| `apps/bot/src/telegram/local-voice.integration.test.ts:405` | consumes concurrent confirmations before either can duplicate a write | C |
| `apps/bot/src/telegram/local-voice.integration.test.ts:448` | does not deliver private recognized text after the owner is blocked during STT | C |
| `packages/core/src/campus-map.test.ts:61` | binds every public PNG to real source geometry, exact room, byte count and hash | D |

**A. Проверка владельца каталога.** Первые три теста останавливаются в
`ChatgptPlanVault.initialize` с `chatgpt_private_directory_required`.
В текущем Node для Windows `typeof process.getuid` вернул `undefined`.
Проверка `folder.uid !== process.getuid?.()` в
`apps/bot/src/chatgpt-plan-vault.ts:156` отклоняет каталог до проверки
сценария обмена, блокировки или импорта. Отдельная CLI-утилита
`scripts/chatgpt-plan-companion.ts` действительно зависит от этих POSIX-свойств
и в этой конфигурации Windows останавливается. В маршрутах
`/api/agata/v1/*` используется `agata-grant.ts`. Реализация провайдера
подписки в Python-проекте Агаты использует `telegram_agata/auth.py` и
`telegram_agata/provider.py`.

**B. Создание симлинка.** Тест успешно проходит шаг с отказом при широких
правах, затем сам вызов `fs.symlink` в тесте под текущей учётной записью
Windows возвращает `EPERM: operation not permitted, symlink`. После этого
тест уже не доходит до проверки симлинка внутри хранилища. Запуск с правами
администратора и ослабление проверок хранилища для подключения Агаты не нужны.

**C. Локальный HTTP-транспорт тестов.** Обе группы создают отдельный
HTTP-сервер с `listen(0, "127.0.0.1")`. Диапазон динамических TCP-портов
на этой машине — 1024–15000. В него входят порты, запрещённые Node Fetch.
В первом полном прогоне Vitest показал `TypeError: fetch failed` с причиной
`bad port`. Для воспроизведения временный загрузчик в тестовом процессе
привязал эти серверы к 6669 на loopback: пять тестов получили именно
`bad port` до входа в обработчик. На отдельных разрешённых портах в диапазоне
от 31921 те же пять тестов прошли. Каждому серверу выделялся отдельный порт,
чтобы исключить повторное использование закрытого HTTP-соединения.
Параметры сети Windows не менялись. Штатный сервер LifeOS слушает
`config.port` (`apps/bot/src/index.ts:41`), Python-клиент Агаты использует
заданный оператором адрес.

**D. Байтовый хеш карты кампуса.** Первая упавшая проверка читает
`apps/tma/src/assets/campus-map/C1_1_1.svg`. Хеш рабочего файла —
`bb7acdbcac41d4f98db920c9a46e532d783b45e17cb86f40630de3733791c446`.
Хеш Git-объекта совпал с манифестом —
`3334c6b7025872a457e0607db6dd051245ae449e51aeaa129a0f39161e290df4`.
`core.autocrlf=true`, `git ls-files --eol` показал `i/lf w/crlf`.
После нормализации 119 переводов строк копия побайтово совпала с Git-объектом.
Сбой касается проверки исходной геометрии карты для TMA. Вызовы API Агаты
эти файлы не читают.

## Результаты повторной проверки

- Первый полный прогон Windows 24 ноября: 2324 из 2334 тестов прошли,
  десять падений перечислены выше. На Linux в том же исходном срезе прошли
  2334 из 2334.
- При повторном полном прогоне Windows 25 ноября прошли 2328 из 2334.
  Сохранились четыре сбоя хранилища и один сбой SVG. Все пять исходных
  HTTP-сценариев прошли. Тест `routes and acknowledges bank callback queries
  from the clicking user` (`apps/bot/src/server.test.ts:1763`) в этом прогоне
  получил `fetch failed`. JSON-отчёт сохранил только верхнее исключение.
  В контролируемом повторе этот тест тоже получил `bad port` на 6669 и прошёл
  на разрешённом порту. Номер порта первоначального сбоя этого теста неизвестен.
- Прошли проверка TypeScript всего монорепозитория, 32 из 32 тематических
  тестов API, возможностей TMA и контракта Агаты, а также 2 из 2 тестов
  Python-клиента по HTTP.
- В отдельном Windows-процессе настоящий Python-клиент Агаты обратился к
  настоящему Node-серверу LifeOS на loopback с изолированным тестовым
  хранилищем. Сервер вернул ожидаемые результаты семи операций: план и
  тренировки — `empty`, расписание, календарь и источники — `success`,
  дедлайны и оценки — `unavailable` при отключённом в fixture LMS.
  В расписании проверена заранее заданная аудитория. После удаления
  временного grant тот же клиент получил отказ в авторизации.

Для повторения штатных проверок из корня LifeOS, после установки зависимостей:

```powershell
corepack pnpm typecheck
node node_modules/vitest/vitest.mjs run
node node_modules/vitest/vitest.mjs run apps/bot/src/agata-read.test.ts apps/bot/src/agata-routes.test.ts packages/core/src/agata.test.ts
git ls-files --eol apps/tma/src/assets/campus-map/C1_1_1.svg
netsh int ipv4 show dynamicport tcp
```

Рабочий профиль владельца, production и учётные данные в этой проверке не
использовались. Отдельная проверка с живым PostgreSQL и синтетическими
данными описана в [инструкции API](AGATA_READ_API.md).
