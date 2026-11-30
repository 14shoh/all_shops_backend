import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { readFileSync } from 'fs';
import { json, urlencoded } from 'express';
import { AppModule } from './app.module';
import { getJwtSecret } from './config/jwt-secret';

/**
 * HTTPS включается, если заданы пути к сертификату и ключу
 * (например, от Let's Encrypt). Иначе сервер работает по HTTP —
 * тогда HTTPS должен обеспечивать обратный прокси (nginx, Caddy).
 */
function httpsOptions() {
  const keyPath = process.env.SSL_KEY_PATH;
  const certPath = process.env.SSL_CERT_PATH;
  if (!keyPath || !certPath) return undefined;
  return { key: readFileSync(keyPath), cert: readFileSync(certPath) };
}

/**
 * CORS_ORIGINS — адреса веб-панели через запятую.
 * Мобильным приложениям CORS не нужен. Если переменная не задана,
 * разрешены все адреса (удобно при разработке).
 */
function corsOrigin(): boolean | string[] {
  const list = (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return list.length > 0 ? list : true;
}

async function bootstrap() {
  // Проверяем секрет до старта, чтобы получить понятную ошибку, а не падение внутри модуля
  getJwtSecret();

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    httpsOptions: httpsOptions(),
  });

  // За обратным прокси берём настоящий IP клиента из X-Forwarded-For:
  // иначе ограничение попыток входа считало бы всех пользователей одним адресом
  if (process.env.TRUST_PROXY) {
    app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : process.env.TRUST_PROXY);
  }

  // Увеличенный лимит тела запроса — для инвентаризации с большим числом товаров
  app.use(json({ limit: '50mb' }));
  app.use(urlencoded({ extended: true, limit: '50mb' }));

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.enableCors({
    origin: corsOrigin(),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });

  const port = process.env.PORT ?? 3000;
  // Слушаем на всех интерфейсах для доступа с мобильных устройств
  await app.listen(port, '0.0.0.0');
  const scheme = httpsOptions() ? 'https' : 'http';
  console.log(`Application is running on: ${scheme}://localhost:${port}`);
}
bootstrap();
