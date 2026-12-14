# Webhook Delivery API

[English](#english) · [Português](#português) · [Español](#español)

![CI](https://github.com/SAMUKANINJA/webhook-delivery-api/actions/workflows/ci.yml/badge.svg)

A backend service that sends webhooks for other systems: register endpoints, publish events, and every subscriber gets a **signed** HTTP delivery with **automatic retries**, a **delivery log** and **manual replay**.

**Stack:** Node.js 22 · TypeScript · NestJS · PostgreSQL · Prisma · Redis · BullMQ · Swagger/OpenAPI · Vitest · Docker · GitHub Actions

---

## English

### What it does

- **Projects and API keys:** each project gets its own key (`whk_...`). Only a SHA-256 hash is stored.
- **Endpoints:** register URLs and choose which events they receive (`order.created`, `order.*` or `*`). Pause, edit, delete or rotate the signing secret.
- **Signed deliveries:** every request carries `webhook-signature: t=<unix time>,v1=<HMAC-SHA256>` over `timestamp.body`, so receivers can check that it came from you and block replays.
- **Retries with exponential backoff and jitter:** a failed delivery is retried (30s, 1m, 2m, ...) up to `MAX_ATTEMPTS`, then marked `DEAD`.
- **Delivery log and replay:** list deliveries by status and retry any failed or dead one by hand.
- **Idempotency:** send `Idempotency-Key` and a repeated request returns the first event instead of sending it twice.
- **SSRF protection:** in production, endpoints must be public `https` URLs. Private, loopback and cloud metadata addresses are refused, and the check runs again before every request.
- **Rate limiting, input validation, cursor pagination, health check and OpenAPI docs** at `/docs`.

### Run it locally

You need Node.js 22 and Docker (only for PostgreSQL and Redis).

```bash
git clone https://github.com/SAMUKANINJA/webhook-delivery-api.git
cd webhook-delivery-api
cp .env.example .env
docker compose up -d db redis
npm install
export $(grep -v '^#' .env | xargs)
npx prisma migrate deploy
npm run build
npm start
```

The API runs on http://localhost:3000 and the interactive docs on http://localhost:3000/docs.

### Test the API step by step

Open a second terminal for the commands below. They use `curl` and `node` only.

**1. Create a project and keep the API key** (shown only once):

```bash
KEY=$(curl -s -X POST localhost:3000/v1/projects \
  -H 'content-type: application/json' -d '{"name":"Demo Store"}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).apiKey')
echo $KEY
```

**2. Register an endpoint and keep its signing secret:**

```bash
SECRET=$(curl -s -X POST localhost:3000/v1/endpoints \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"url":"http://localhost:4000/webhooks","eventTypes":["order.*"]}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).secret')
echo $SECRET
```

**3. Start the test receiver** in a third terminal. It checks each signature and answers `500` to the first request, so you can watch a retry:

```bash
WEBHOOK_SECRET=<paste the secret> FAIL_FIRST=1 npm run receiver
```

**4. Publish an event:**

```bash
curl -s -X POST localhost:3000/v1/events \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -H 'Idempotency-Key: order-1042' \
  -d '{"type":"order.created","payload":{"orderId":"1042","total":129.9,"currency":"BRL"}}'
```

The receiver prints `✗ ... answering 500 on purpose`, and about 2 seconds later `✓ order.created ... signature valid: true`.

**5. Look at the delivery log:**

```bash
curl -s "localhost:3000/v1/deliveries" -H "Authorization: Bearer $KEY"
curl -s "localhost:3000/v1/deliveries?status=DEAD" -H "Authorization: Bearer $KEY"
```

**6. Replay a failed or dead delivery:**

```bash
curl -s -X POST localhost:3000/v1/deliveries/<delivery id>/retry -H "Authorization: Bearer $KEY"
```

Sending step 4 again with the same `Idempotency-Key` returns the same event with `"duplicate": true`.

### Verify a signature in your own receiver

```js
import { createHmac, timingSafeEqual } from "node:crypto";

export function verify(secret, rawBody, header, toleranceSeconds = 300) {
  const { t, v1 } = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  if (!t || !v1 || Math.abs(Date.now() / 1000 - Number(t)) > toleranceSeconds) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest();
  const given = Buffer.from(v1, "hex");
  return expected.length === given.length && timingSafeEqual(expected, given);
}
```

Use the raw request body, before any JSON parsing.

### Run the tests

```bash
npm test
```

23 tests: unit tests for signing, backoff, URL safety, event matching, API keys, pagination and config, plus end-to-end tests that start the whole API against real PostgreSQL and Redis (delivery, signature, idempotency, retries, dead deliveries, replay and pagination). The end-to-end tests are skipped when `DATABASE_URL` is not set. CI runs everything on every push, plus a Docker build.

### Everything in Docker

```bash
docker compose up --build
```

This starts PostgreSQL, Redis, the migrations, the API and a test receiver. Inside the Docker network, register `http://receiver:4000/webhooks` as the endpoint URL and follow the steps above. The receiver logs show each delivery (`docker compose logs -f receiver`).

### API

| Method | Path | What it does |
| --- | --- | --- |
| POST | `/v1/projects` | Create a project and get its API key |
| POST | `/v1/endpoints` | Register an endpoint (returns its secret) |
| GET | `/v1/endpoints` | List endpoints |
| GET / PATCH / DELETE | `/v1/endpoints/:id` | Read, update or pause (`enabled: false`), delete |
| POST | `/v1/endpoints/:id/rotate-secret` | New signing secret |
| POST | `/v1/events` | Publish an event (`Idempotency-Key` optional) |
| GET | `/v1/events`, `/v1/events/:id` | List events, or one event with its deliveries |
| GET | `/v1/deliveries?status=FAILED` | Delivery log, filter by status or endpoint |
| POST | `/v1/deliveries/:id/retry` | Replay a delivery |
| GET | `/health` | Database check |

All `/v1` routes except project creation need `Authorization: Bearer <API key>`. Lists take `limit` and `cursor`.

### Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | required | PostgreSQL connection string |
| `REDIS_URL` | `redis://localhost:6379` | Redis for the delivery queue |
| `PORT` | `3000` | HTTP port |
| `MAX_ATTEMPTS` | `6` | Attempts before a delivery is `DEAD` |
| `RETRY_BASE_MS` / `RETRY_MAX_MS` | `30000` / 6 h | First retry delay, doubled each time, and its cap |
| `REQUEST_TIMEOUT_MS` | `10000` | Timeout per delivery request |
| `ALLOW_PRIVATE_URLS` / `ALLOW_INSECURE_URLS` | on in development, off in production | Allow localhost and plain `http` endpoints |
| `RUN_WORKER` | `true` | Run the delivery worker in the API process (set `false` to scale them apart) |

### Project structure

```
src/
  auth/         API keys and the guard
  projects/     project creation
  endpoints/    endpoint CRUD and secret rotation
  events/       publishing, fan-out to subscribers, idempotency
  deliveries/   queue, worker, signing, backoff, SSRF guard, delivery log
  health/       health check
prisma/         schema and migrations
scripts/        receiver.mjs, a test receiver with signature checks
test/           end-to-end tests
```

---

## Português

### O que faz

Serviço de back-end que envia webhooks para outros sistemas: você cadastra endpoints, publica eventos e cada assinante recebe uma entrega HTTP **assinada**, com **novas tentativas automáticas**, **histórico de entregas** e **reenvio manual**.

- **Projetos e chaves de API:** cada projeto tem sua chave (`whk_...`). Só o hash SHA-256 fica salvo.
- **Endpoints:** cadastre URLs e escolha os eventos que cada uma recebe (`order.created`, `order.*` ou `*`). Dá para pausar, editar, excluir ou trocar o segredo de assinatura.
- **Entregas assinadas:** toda requisição leva `webhook-signature: t=<horário unix>,v1=<HMAC-SHA256>` sobre `timestamp.corpo`, para o receptor confirmar a origem e bloquear reenvios maliciosos.
- **Novas tentativas com backoff exponencial e jitter:** a entrega que falha é tentada de novo (30 s, 1 min, 2 min, ...) até `MAX_ATTEMPTS` e depois fica `DEAD`.
- **Histórico e reenvio:** liste entregas por status e reenvie qualquer uma que falhou.
- **Idempotência:** com o cabeçalho `Idempotency-Key`, uma requisição repetida devolve o primeiro evento em vez de enviar duas vezes.
- **Proteção contra SSRF:** em produção, só URLs `https` públicas. Endereços privados, de loopback e de metadados de nuvem são recusados, e a checagem roda de novo antes de cada envio.
- **Limite de requisições, validação de dados, paginação por cursor, health check e documentação OpenAPI** em `/docs`.

### Como rodar

Precisa de Node.js 22 e Docker (só para o PostgreSQL e o Redis).

```bash
git clone https://github.com/SAMUKANINJA/webhook-delivery-api.git
cd webhook-delivery-api
cp .env.example .env
docker compose up -d db redis
npm install
export $(grep -v '^#' .env | xargs)
npx prisma migrate deploy
npm run build
npm start
```

A API sobe em http://localhost:3000 e a documentação interativa em http://localhost:3000/docs.

### Como testar a API passo a passo

Use um segundo terminal. Os comandos usam só `curl` e `node`.

**1. Crie um projeto e guarde a chave de API** (ela aparece uma vez só):

```bash
KEY=$(curl -s -X POST localhost:3000/v1/projects \
  -H 'content-type: application/json' -d '{"name":"Loja Demo"}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).apiKey')
echo $KEY
```

**2. Cadastre um endpoint e guarde o segredo de assinatura:**

```bash
SECRET=$(curl -s -X POST localhost:3000/v1/endpoints \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"url":"http://localhost:4000/webhooks","eventTypes":["order.*"]}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).secret')
echo $SECRET
```

**3. Suba o receptor de teste** num terceiro terminal. Ele confere cada assinatura e responde `500` na primeira requisição, para você ver uma nova tentativa:

```bash
WEBHOOK_SECRET=<cole o segredo> FAIL_FIRST=1 npm run receiver
```

**4. Publique um evento:**

```bash
curl -s -X POST localhost:3000/v1/events \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -H 'Idempotency-Key: order-1042' \
  -d '{"type":"order.created","payload":{"orderId":"1042","total":129.9,"currency":"BRL"}}'
```

O receptor mostra `✗ ... answering 500 on purpose` e, uns 2 segundos depois, `✓ order.created ... signature valid: true`.

**5. Veja o histórico de entregas:**

```bash
curl -s "localhost:3000/v1/deliveries" -H "Authorization: Bearer $KEY"
curl -s "localhost:3000/v1/deliveries?status=DEAD" -H "Authorization: Bearer $KEY"
```

**6. Reenvie uma entrega que falhou:**

```bash
curl -s -X POST localhost:3000/v1/deliveries/<id da entrega>/retry -H "Authorization: Bearer $KEY"
```

Se repetir o passo 4 com a mesma `Idempotency-Key`, a API devolve o mesmo evento com `"duplicate": true`.

### Como validar a assinatura no seu receptor

O código em Node está na seção em inglês, em "Verify a signature in your own receiver". Use o corpo bruto da requisição, antes de converter o JSON.

### Testes

```bash
npm test
```

São 23 testes: unitários (assinatura, backoff, segurança de URL, filtro de eventos, chaves de API, paginação e configuração) e de ponta a ponta, que sobem a API inteira com PostgreSQL e Redis reais (entrega, assinatura, idempotência, novas tentativas, entregas mortas, reenvio e paginação). Os de ponta a ponta são pulados quando `DATABASE_URL` não está definida. O CI roda tudo a cada push, além do build da imagem Docker.

### Tudo no Docker

```bash
docker compose up --build
```

Sobe PostgreSQL, Redis, migrações, a API e um receptor de teste. Dentro da rede do Docker, cadastre `http://receiver:4000/webhooks` como URL do endpoint e siga os passos acima. Os logs do receptor mostram cada entrega (`docker compose logs -f receiver`).

A lista de rotas, as variáveis de configuração e a estrutura de pastas estão na seção em inglês.

---

## Español

### Qué hace

Servicio de back-end que envía webhooks para otros sistemas: registras endpoints, publicas eventos y cada suscriptor recibe una entrega HTTP **firmada**, con **reintentos automáticos**, **historial de entregas** y **reenvío manual**.

- **Proyectos y claves de API:** cada proyecto tiene su clave (`whk_...`). Solo se guarda el hash SHA-256.
- **Endpoints:** registra URLs y elige qué eventos recibe cada una (`order.created`, `order.*` o `*`). Se pueden pausar, editar, eliminar o rotar el secreto de firma.
- **Entregas firmadas:** cada solicitud lleva `webhook-signature: t=<hora unix>,v1=<HMAC-SHA256>` sobre `timestamp.cuerpo`, para que el receptor confirme el origen y bloquee repeticiones.
- **Reintentos con backoff exponencial y jitter:** una entrega fallida se reintenta (30 s, 1 min, 2 min, ...) hasta `MAX_ATTEMPTS` y luego queda `DEAD`.
- **Historial y reenvío:** lista entregas por estado y reenvía cualquiera que haya fallado.
- **Idempotencia:** con la cabecera `Idempotency-Key`, una solicitud repetida devuelve el primer evento en lugar de enviarlo dos veces.
- **Protección contra SSRF:** en producción, solo URLs `https` públicas. Se rechazan direcciones privadas, de loopback y de metadatos de la nube, y la comprobación se repite antes de cada envío.
- **Límite de solicitudes, validación, paginación por cursor, health check y documentación OpenAPI** en `/docs`.

### Cómo ejecutarlo

Necesitas Node.js 22 y Docker (solo para PostgreSQL y Redis).

```bash
git clone https://github.com/SAMUKANINJA/webhook-delivery-api.git
cd webhook-delivery-api
cp .env.example .env
docker compose up -d db redis
npm install
export $(grep -v '^#' .env | xargs)
npx prisma migrate deploy
npm run build
npm start
```

La API corre en http://localhost:3000 y la documentación interactiva en http://localhost:3000/docs.

### Cómo probar la API paso a paso

Usa una segunda terminal. Los comandos usan solo `curl` y `node`.

**1. Crea un proyecto y guarda la clave de API** (se muestra una sola vez):

```bash
KEY=$(curl -s -X POST localhost:3000/v1/projects \
  -H 'content-type: application/json' -d '{"name":"Tienda Demo"}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).apiKey')
echo $KEY
```

**2. Registra un endpoint y guarda su secreto de firma:**

```bash
SECRET=$(curl -s -X POST localhost:3000/v1/endpoints \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"url":"http://localhost:4000/webhooks","eventTypes":["order.*"]}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).secret')
echo $SECRET
```

**3. Inicia el receptor de prueba** en una tercera terminal. Comprueba cada firma y responde `500` a la primera solicitud, para que veas un reintento:

```bash
WEBHOOK_SECRET=<pega el secreto> FAIL_FIRST=1 npm run receiver
```

**4. Publica un evento:**

```bash
curl -s -X POST localhost:3000/v1/events \
  -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -H 'Idempotency-Key: order-1042' \
  -d '{"type":"order.created","payload":{"orderId":"1042","total":129.9,"currency":"BRL"}}'
```

El receptor muestra `✗ ... answering 500 on purpose` y, unos 2 segundos después, `✓ order.created ... signature valid: true`.

**5. Revisa el historial de entregas:**

```bash
curl -s "localhost:3000/v1/deliveries" -H "Authorization: Bearer $KEY"
curl -s "localhost:3000/v1/deliveries?status=DEAD" -H "Authorization: Bearer $KEY"
```

**6. Reenvía una entrega fallida:**

```bash
curl -s -X POST localhost:3000/v1/deliveries/<id de la entrega>/retry -H "Authorization: Bearer $KEY"
```

Si repites el paso 4 con la misma `Idempotency-Key`, la API devuelve el mismo evento con `"duplicate": true`.

### Cómo validar la firma en tu receptor

El código en Node está en la sección en inglés, en "Verify a signature in your own receiver". Usa el cuerpo sin procesar de la solicitud, antes de convertir el JSON.

### Pruebas

```bash
npm test
```

Son 23 pruebas: unitarias (firma, backoff, seguridad de URL, filtro de eventos, claves de API, paginación y configuración) y de extremo a extremo, que levantan toda la API con PostgreSQL y Redis reales (entrega, firma, idempotencia, reintentos, entregas muertas, reenvío y paginación). Las de extremo a extremo se omiten si `DATABASE_URL` no está definida. El CI ejecuta todo en cada push, además del build de la imagen Docker.

### Todo en Docker

```bash
docker compose up --build
```

Levanta PostgreSQL, Redis, las migraciones, la API y un receptor de prueba. Dentro de la red de Docker, registra `http://receiver:4000/webhooks` como URL del endpoint y sigue los pasos de arriba. Los logs del receptor muestran cada entrega (`docker compose logs -f receiver`).

La lista de rutas, las variables de configuración y la estructura de carpetas están en la sección en inglés.

---

MIT License · Samuel Vieira
