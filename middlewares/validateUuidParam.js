/**
 * middlewares/validateUuidParam.js
 *
 * Menolak parameter URL yang bukan UUID dengan 400, sebelum query ke database.
 * PostgreSQL menolak string non-UUID pada kolom bertipe uuid dengan error,
 * sehingga tanpa guard ini request seperti GET /api/services/abc berujung 500.
 *
 * Penggunaan (di file route):
 *   const { registerUuidParams } = require('../middlewares/validateUuidParam');
 *   registerUuidParams(router, ['id', 'portfolio_id']);
 */

const { isValidUUID, ERROR_MESSAGES } = require('../utils/validators');

/**
 * Handler untuk router.param().
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 * @param {string} value - Nilai parameter dari URL
 */
function validateUuidParam(req, res, next, value) {
  if (!isValidUUID(value)) {
    return res.status(400).json({ success: false, pesan: ERROR_MESSAGES.INVALID_UUID });
  }
  return next();
}

/**
 * Memasang validasi UUID untuk beberapa nama parameter sekaligus.
 *
 * @param {import('express').Router} router
 * @param {string[]} paramNames - Nama parameter route, misal ['id', 'sector_id']
 */
function registerUuidParams(router, paramNames) {
  paramNames.forEach((name) => router.param(name, validateUuidParam));
}

module.exports = { validateUuidParam, registerUuidParams };
