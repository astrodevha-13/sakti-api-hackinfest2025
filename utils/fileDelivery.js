/**
 * utils/fileDelivery.js
 *
 * Pendukung penyajian file marketing kit lewat backend:
 *   - token akses file berumur pendek (dipakai tab baru yang tidak membawa header Authorization)
 *   - header Content-Disposition yang aman untuk nama file apa pun
 *
 * Token ditandatangani dengan kunci turunan dari JWT_SECRET (HMAC dengan label
 * khusus), sehingga token file tidak pernah bisa dipakai sebagai access token
 * login, dan sebaliknya.
 */

const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const FILE_TOKEN_AUDIENCE = 'marketing-kit-file';

/**
 * @returns {Buffer} Kunci penandatangan token file
 * @throws {Error} Jika JWT_SECRET tidak dikonfigurasi
 */
function getSigningKey() {
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET tidak dikonfigurasi. Periksa file .env.');
  }
  return crypto.createHmac('sha256', process.env.JWT_SECRET).update(FILE_TOKEN_AUDIENCE).digest();
}

/**
 * Membuat token akses satu marketing kit.
 *
 * @param {{ kitId: string, userId: string }} claims
 * @param {number} ttlSeconds - Masa berlaku token
 * @returns {string}
 */
function issueFileAccessToken({ kitId, userId }, ttlSeconds) {
  return jwt.sign({ kit: kitId }, getSigningKey(), {
    audience: FILE_TOKEN_AUDIENCE,
    subject: String(userId),
    expiresIn: ttlSeconds,
  });
}

/**
 * Memverifikasi token akses untuk marketing kit tertentu.
 *
 * @param {string} token
 * @param {string} kitId - Kit yang sedang diminta; harus sama dengan isi token
 * @returns {object} Payload token
 * @throws {jwt.JsonWebTokenError|jwt.TokenExpiredError} Jika token tidak valid
 */
function verifyFileAccessToken(token, kitId) {
  const payload = jwt.verify(token, getSigningKey(), { audience: FILE_TOKEN_AUDIENCE });
  if (payload.kit !== kitId) {
    throw new jwt.JsonWebTokenError('Token bukan untuk file ini');
  }
  return payload;
}

/**
 * Membuat nilai header Content-Disposition dengan nama file yang aman:
 * fallback ASCII untuk browser lama dan filename* (RFC 5987) untuk karakter Unicode.
 *
 * @param {'inline'|'attachment'} disposition
 * @param {string} filename
 * @returns {string}
 */
function buildContentDisposition(disposition, filename) {
  const asciiName = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\/]/g, '_');
  const encodedName = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodedName}`;
}

module.exports = { issueFileAccessToken, verifyFileAccessToken, buildContentDisposition };
