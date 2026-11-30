/**
 * Секрет для подписи JWT. Раньше при пустой переменной использовалась
 * строка из исходного кода — токен мог подделать любой, кто её видел.
 * Теперь сервер не запускается без собственного секрета.
 */
const KNOWN_WEAK_SECRETS = new Set([
  'your-secret-key-change-in-production',
  'secret',
  'changeme',
]);

export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret || KNOWN_WEAK_SECRETS.has(secret)) {
    throw new Error(
      'JWT_SECRET не задан или небезопасен. Укажите в .env длинную случайную строку, например: ' +
        'node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"',
    );
  }
  if (secret.length < 16) {
    throw new Error('JWT_SECRET слишком короткий: нужно не меньше 16 символов.');
  }
  return secret;
}
