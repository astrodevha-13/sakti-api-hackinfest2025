/**
 * controllers/marketingKitController.js
 *
 * Mengelola operasi CRUD Marketing Kit:
 * - Upload file ke Cloudinary (multiple file sekaligus)
 * - Download dengan signed URL (expire 60 detik)
 * - Pencatatan log download untuk audit trail
 *
 * Seluruh endpoint dilindungi oleh middleware autentikasi.
 * Endpoint create/update/delete memerlukan role 'management' atau 'admin' (WRITE_ROLES).
 *
 * ============================================================
 * ARSITEKTUR DOWNLOAD
 * ============================================================
 * POST /api/marketing-kits/:id/download
 *   1. Validasi purpose (wajib diisi)
 *   2. Cari marketing kit di DB
 *   3. Catat DownloadLog ke DB
 *   4. Terbitkan tautan file bertoken (berlaku 60 detik) dan kembalikan sebagai file_url
 *
 * GET /api/marketing-kits/:id/file?token=...
 *   Dibuka client di tab baru (navigasi browser tidak membawa header Authorization,
 *   sehingga otorisasi memakai token dari langkah di atas). Backend mengambil file
 *   dari Cloudinary lewat signed URL lalu menyajikannya: PDF inline, format Office
 *   sebagai unduhan. File tidak pernah dibuka langsung dari URL Cloudinary.
 *
 * Token dan signed URL berumur 60 detik untuk mencegah sharing ulang.
 *
 * ============================================================
 * PANDUAN MAINTENANCE
 * ============================================================
 * - safeUnlink()      : Selalu gunakan untuk hapus file temp, bukan fs.unlink() langsung
 * - normalizeServiceIds() : Mendukung berbagai format input (array, JSON, comma-separated)
 * - ensureCloudinaryConfigured() : Cek konfigurasi sebelum upload
 * - getMarketingKitWithRelations() : Sentralisasi include relasi
 */

// ============================================================
// Dependencies
// ============================================================
const { MarketingKit, Service, User, DownloadLog, sequelize } = require('../models');
const fsPromises = require('fs').promises;
const path = require('path');
const { Op } = require('sequelize');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { parsePagination, buildPaginationMeta, toSearchPattern } = require('../utils/validators');
const { issueFileAccessToken, verifyFileAccessToken, buildContentDisposition } = require('../utils/fileDelivery');
const cloudinary = require('../config/cloudinary');

// ============================================================
// Constants
// ============================================================

/** Ukuran file maksimum yang diizinkan (10 MB) */
const MAX_FILE_SIZE_MB = 10;
const MAX_FILE_SIZE_BYTES = MAX_FILE_SIZE_MB * 1024 * 1024;

/** MIME types yang diizinkan */
const ALLOWED_MIME = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',   // .docx
  'application/vnd.openxmlformats-officedocument.presentationml.presentation', // .pptx
]);

/** Ekstensi file yang diizinkan */
const ALLOWED_EXT = new Set(['.pdf', '.doc', '.docx', '.ppt', '.pptx']);

/**
 * Tipe penyimpanan Cloudinary untuk upload baru. 'authenticated' membuat URL
 * asli file tidak bisa dibuka langsung; file hanya bisa diambil lewat signed URL
 * dari endpoint download, yang selalu mencatat download_logs.
 */
const SECURE_DELIVERY_TYPE = 'authenticated';

/** Masa berlaku tautan file dan signed URL Cloudinary (detik) */
const DOWNLOAD_URL_TTL_SECONDS = 60;

/**
 * Cara penyajian per ekstensi. Hanya PDF yang bisa ditampilkan browser di tab baru;
 * format Office selalu diunduh dengan nama file yang benar.
 */
const FILE_DELIVERY = {
  '.pdf': { mime: 'application/pdf', disposition: 'inline' },
  '.doc': { mime: 'application/msword', disposition: 'attachment' },
  '.docx': { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', disposition: 'attachment' },
  '.ppt': { mime: 'application/vnd.ms-powerpoint', disposition: 'attachment' },
  '.pptx': { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', disposition: 'attachment' },
};

/**
 * Kolom marketing kit yang boleh dikirim ke client. Lokasi file
 * (file_path, cloudinary_public_id, delivery_type) sengaja tidak pernah dikirim.
 */
const PUBLIC_KIT_ATTRIBUTES = ['id', 'name', 'file_type', 'uploaded_by', 'created_at', 'updated_at'];

/**
 * Opsi Cloudinary untuk menghapus/mengakses file sesuai tipe penyimpanannya.
 * @param {MarketingKit|{delivery_type?: string}} kit
 */
function cloudinaryFileOptions(kit) {
  return { resource_type: 'raw', type: kit.delivery_type || 'upload' };
}

/**
 * Mengunggah file ke Cloudinary sebagai file privat (authenticated).
 * @param {string} filePath - Path file sementara dari multer
 */
function uploadPrivateFile(filePath) {
  return cloudinary.uploader.upload(filePath, {
    folder: 'marketing_kits',
    resource_type: 'raw',
    type: SECURE_DELIVERY_TYPE,
    use_filename: true,
    unique_filename: true,
    overwrite: false,
  });
}

/**
 * Bentuk respons publik marketing kit (tanpa lokasi file).
 * @param {MarketingKit} kit
 */
function toPublicKit(kit) {
  const json = kit.toJSON();
  return Object.fromEntries(
    Object.entries(json).filter(([key]) => !['file_path', 'cloudinary_public_id', 'delivery_type'].includes(key))
  );
}

// ============================================================
// Helper Functions (Private)
// ============================================================

/**
 * Normalisasi input service_ids dari berbagai format form-data.
 * Mendukung: array, JSON string, comma-separated, single string.
 *
 * @param {any} input - req.body.service_ids atau req.body['service_ids[]']
 * @returns {string[]} Array of service ID (unique)
 */
function normalizeServiceIds(input) {
  if (!input) return [];
  if (Array.isArray(input)) return [...new Set(input.map(String))];
  if (typeof input === 'string') {
    const s = input.trim();
    if ((s.startsWith('[') && s.endsWith(']')) || (s.startsWith('"') && s.endsWith('"'))) {
      try {
        const parsed = JSON.parse(s);
        if (Array.isArray(parsed)) return [...new Set(parsed.map(String))];
        return parsed ? [String(parsed)] : [];
      } catch {}
    }
    if (s.includes(',')) {
      return [...new Set(s.split(',').map(v => v.trim()).filter(Boolean))];
    }
    return [s];
  }
  return [];
}

/**
 * Validasi file berdasarkan MIME type dan ekstensi.
 *
 * @param {Object} file - Multer file object
 * @returns {boolean}
 */
function isAllowedFile(file) {
  if (!file) return false;
  const ext = path.extname(file.originalname || '').toLowerCase();
  const byMime = file.mimetype ? ALLOWED_MIME.has(file.mimetype) : false;
  const byExt = ext ? ALLOWED_EXT.has(ext) : false;
  return byMime || byExt;
}

/**
 * Hapus file dari disk dengan aman (tidak throw error jika file tidak ada).
 * selalu gunakan fungsi ini, BUKAN fs.unlink(path, callback).
 *
 * @param {string|null} filePath - Path file yang akan dihapus
 */
async function safeUnlink(filePath) {
  if (!filePath) return;
  try {
    await fsPromises.unlink(filePath);
  } catch {
    // ignore
  }
}

/**
 * Cek konfigurasi Cloudinary sebelum upload.
 *
 * @returns {boolean} true jika Cloudinary siap digunakan
 */
function ensureCloudinaryConfigured() {
  const hasUrl = !!process.env.CLOUDINARY_URL;
  const hasTriplet = !!(
    cloudinary.config().cloud_name &&
    cloudinary.config().api_key &&
    cloudinary.config().api_secret
  );
  return hasUrl || hasTriplet;
}

/**
 * Ambil satu marketing kit dengan relasi lengkap (services & uploader).
 *
 * @param {string} id - UUID marketing kit
 * @returns {Promise<MarketingKit|null>}
 */
async function getMarketingKitWithRelations(id) {
  return MarketingKit.findByPk(id, {
    attributes: PUBLIC_KIT_ATTRIBUTES,
    include: [
      {
        model: Service,
        as: 'services',
        attributes: ['id', 'name', 'code'],
        through: { attributes: [] },
      },
      {
        model: User,
        as: 'uploader',
        attributes: ['id', 'full_name', 'email'],
      },
    ],
  });
}

// ============================================================
// Controllers
// ============================================================

/**
 * GET /api/marketing-kits
 *
 * Daftar marketing kit berpaginasi dengan filter opsional:
 * - search: nama kit atau nama/kode layanan terkait
 * - service: ID layanan terkait
 * - file_type: tipe file
 *
 * Dua tahap query: (1) cari ID kit yang cocok dengan filter, (2) muat kit beserta
 * SELURUH layanan terkaitnya. Filter tidak boleh ikut memangkas relasi services,
 * karena form edit menyimpan ulang daftar layanan dari data ini.
 */
exports.getAllMarketingKits = async (req, res) => {
  try {
    const { service, file_type } = req.query;
    const { limit, page, offset } = parsePagination(req.query);
    const searchPattern = toSearchPattern(req.query.search);

    const where = {};
    if (file_type) where.file_type = file_type;
    if (searchPattern) {
      where[Op.or] = [
        { name: { [Op.iLike]: searchPattern } },
        { '$services.name$': { [Op.iLike]: searchPattern } },
        { '$services.code$': { [Op.iLike]: searchPattern } },
      ];
    }
    if (service) where['$services.id$'] = service;

    const needsServiceJoin = Boolean(searchPattern || service);
    const filterInclude = needsServiceJoin
      ? [{ model: Service, as: 'services', attributes: [], through: { attributes: [] } }]
      : [];

    const matches = await MarketingKit.findAll({
      attributes: ['id', 'created_at'],
      where,
      include: filterInclude,
      group: ['MarketingKit.id'],
      order: [['created_at', 'DESC'], ['id', 'ASC']],
      subQuery: false,
      raw: true,
    });
    const total = matches.length;
    const pageIds = matches.slice(offset, offset + limit).map((row) => row.id);

    const kits = pageIds.length === 0 ? [] : await MarketingKit.findAll({
      attributes: PUBLIC_KIT_ATTRIBUTES,
      where: { id: pageIds },
      include: [
        {
          model: Service,
          as: 'services',
          attributes: ['id', 'name', 'code'],
          through: { attributes: [] },
        },
        {
          model: User,
          as: 'uploader',
          attributes: ['id', 'full_name', 'email'],
        },
      ],
      order: [[{ model: Service, as: 'services' }, 'name', 'ASC']],
    });

    // Pertahankan urutan hasil tahap 1 (terbaru lebih dulu)
    const kitById = new Map(kits.map((kit) => [kit.id, kit]));
    const marketingKits = pageIds.map((id) => kitById.get(id)).filter(Boolean);

    return res.json({
      success: true,
      data: {
        marketing_kits: marketingKits,
        pagination: buildPaginationMeta({ total, page, limit }),
      },
    });
  } catch (error) {
    console.error('[getAllMarketingKits] Error:', error);
    return res.status(500).json({
      success: false,
      pesan: 'Gagal mengambil daftar marketing kit',
    });
  }
};

/**
 * GET /api/marketing-kits/:id
 *
 * Detail satu marketing kit beserta layanan dan uploader.
 */
exports.getMarketingKitById = async (req, res) => {
  try {
    const marketingKit = await getMarketingKitWithRelations(req.params.id);
    if (!marketingKit) {
      return res.status(404).json({
        success: false,
        pesan: 'Marketing kit tidak ditemukan',
      });
    }
    return res.json({ success: true, data: marketingKit });
  } catch (error) {
    console.error('[getMarketingKitById] Error:', error);
    return res.status(500).json({
      success: false,
      pesan: 'Gagal mengambil detail marketing kit',
    });
  }
};

/**
 * POST /api/marketing-kits
 *
 * Upload satu atau lebih file marketing kit sekaligus.
 * Semua file dikaitkan dengan service_ids yang sama.
 * Operasi dibungkus transaksi; jika gagal, file Cloudinary di-cleanup.
 *
 * Cleanup Cloudinary jika DB INSERT gagal.
 */
exports.createMarketingKit = async (req, res) => {
  let transaction;
  const uploadedPublicIds = [];

  try {
    const files = req.files;
    const rawServiceIds = req.body?.service_ids || req.body?.['service_ids[]'];
    const service_ids = normalizeServiceIds(rawServiceIds);

    let fileTypes = req.body?.file_types || req.body?.['file_types[]'] || [];
    if (!Array.isArray(fileTypes)) fileTypes = [fileTypes];

    if (!files || files.length === 0) {
      return res.status(400).json({ success: false, pesan: 'Minimal satu file harus diunggah' });
    }
    if (!service_ids.length) {
      return res.status(400).json({ success: false, pesan: 'Minimal satu layanan harus dipilih' });
    }
    if (fileTypes.length !== files.length) {
      return res.status(400).json({ success: false, pesan: 'Jumlah tipe file tidak sesuai jumlah file yang diunggah' });
    }

    const servicesCount = await Service.count({ where: { id: service_ids } });
    if (servicesCount !== service_ids.length) {
      return res.status(400).json({ success: false, pesan: 'Terdapat ID layanan yang tidak valid. Periksa kembali pilihan layanan.' });
    }

    if (!ensureCloudinaryConfigured()) {
      return res.status(500).json({ success: false, pesan: 'Konfigurasi Cloudinary tidak lengkap. Hubungi admin sistem.' });
    }

    transaction = await sequelize.transaction();
    const createdKits = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const file_type = (fileTypes[i] || '').trim();

      if (!file_type) {
        await transaction.rollback();
        return res.status(400).json({ success: false, pesan: `Tipe file wajib dipilih untuk file: ${file.originalname}` });
      }
      if (file.size > MAX_FILE_SIZE_BYTES) {
        await transaction.rollback();
        return res.status(400).json({ success: false, pesan: `File "${file.originalname}" melebihi batas ukuran ${MAX_FILE_SIZE_MB} MB` });
      }
      if (!isAllowedFile(file)) {
        await transaction.rollback();
        return res.status(400).json({ success: false, pesan: `Format file tidak didukung: ${path.extname(file.originalname)}. Hanya PDF, DOC, DOCX, PPT, PPTX yang diperbolehkan.` });
      }

      let names = req.body.names || req.body['names[]'];
      if (!Array.isArray(names)) names = names ? [names] : [];
      const displayName = (names[i] && names[i].trim()) ? names[i].trim() : path.parse(file.originalname).name;

      let uploaded;
      try {
        uploaded = await uploadPrivateFile(file.path);
        uploadedPublicIds.push(uploaded.public_id);
      } finally {
        await safeUnlink(file.path);
      }

      let newKit;
      try {
        newKit = await MarketingKit.create(
          {
            name: displayName,
            file_type,
            file_path: uploaded.secure_url,
            cloudinary_public_id: uploaded.public_id,
            delivery_type: SECURE_DELIVERY_TYPE,
            uploaded_by: req.user?.id || null,
          },
          { transaction }
        );
      } catch (dbError) {
        console.error('[createMarketingKit] DB insert gagal, cleanup Cloudinary:', uploaded.public_id);
        await cloudinary.uploader.destroy(uploaded.public_id, cloudinaryFileOptions({ delivery_type: SECURE_DELIVERY_TYPE })).catch(cleanupErr => console.error('[createMarketingKit] Cleanup gagal:', cleanupErr));
        throw dbError;
      }

      await newKit.setServices(service_ids, { transaction });
      createdKits.push(toPublicKit(newKit));
    }

    await transaction.commit();
    return res.status(201).json({
      success: true,
      pesan: `${createdKits.length} marketing kit berhasil diunggah`,
      data: createdKits,
    });
  } catch (err) {
    if (transaction) await transaction.rollback().catch(rbErr => console.error('[createMarketingKit] Rollback error:', rbErr.message));
    for (const publicId of uploadedPublicIds) {
      await cloudinary.uploader.destroy(publicId, cloudinaryFileOptions({ delivery_type: SECURE_DELIVERY_TYPE })).catch(cleanupErr => console.error('[createMarketingKit] Cleanup gagal untuk', publicId, cleanupErr));
    }
    console.error('[createMarketingKit] Error:', err);
    return res.status(500).json({
      success: false,
      pesan: 'Terjadi kesalahan saat mengunggah marketing kit',
      ...(process.env.NODE_ENV === 'development' && { detail: err.message }),
    });
  }
};

/**
 * PUT /api/marketing-kits/:id
 *
 * Update metadata marketing kit (nama, tipe file, layanan terkait) dan/atau file.
 * Jika file baru diupload, file lama di Cloudinary akan dihapus.
 */
exports.updateMarketingKit = async (req, res) => {
  try {
    const { id } = req.params;
    const { name, file_type, service_ids } = req.body;
    const file = req.file;

    const kit = await MarketingKit.findByPk(id);
    if (!kit) {
      if (file) await safeUnlink(file.path);
      return res.status(404).json({ success: false, pesan: 'Marketing kit tidak ditemukan' });
    }

    if (name !== undefined && name.trim()) {
      kit.name = name.trim();
    }
    if (file_type !== undefined) kit.file_type = file_type;

    if (file) {
      if (!isAllowedFile(file)) {
        await safeUnlink(file.path);
        return res.status(400).json({ success: false, pesan: `Format file tidak didukung: ${path.extname(file.originalname)}` });
      }
      if (file.size > MAX_FILE_SIZE_BYTES) {
        await safeUnlink(file.path);
        return res.status(400).json({ success: false, pesan: `Ukuran file melebihi ${MAX_FILE_SIZE_MB} MB` });
      }

      let uploadResult;
      try {
        uploadResult = await uploadPrivateFile(file.path);
      } finally {
        await safeUnlink(file.path);
      }

      if (kit.cloudinary_public_id) {
        await cloudinary.uploader.destroy(kit.cloudinary_public_id, cloudinaryFileOptions(kit))
          .catch((err) => console.warn('[updateMarketingKit] Gagal hapus file lama Cloudinary:', err.message));
      }
      kit.file_path = uploadResult.secure_url;
      kit.cloudinary_public_id = uploadResult.public_id;
      kit.delivery_type = SECURE_DELIVERY_TYPE;
    }

    const rawServiceIds = service_ids ?? req.body?.['service_ids[]'];
    const serviceIdArray = rawServiceIds === undefined ? null : normalizeServiceIds(rawServiceIds);
    if (serviceIdArray) {
      if (!serviceIdArray.length) {
        return res.status(400).json({ success: false, pesan: 'Minimal satu layanan harus dipilih' });
      }
      const servicesCount = await Service.count({ where: { id: serviceIdArray } });
      if (servicesCount !== serviceIdArray.length) {
        return res.status(400).json({ success: false, pesan: 'Terdapat ID layanan yang tidak valid. Periksa kembali pilihan layanan.' });
      }
    }

    await sequelize.transaction(async (transaction) => {
      await kit.save({ transaction });
      if (serviceIdArray) await kit.setServices(serviceIdArray, { transaction });
    });

    const updatedKit = await getMarketingKitWithRelations(id);
    return res.json({
      success: true,
      pesan: 'Marketing kit berhasil diperbarui',
      data: updatedKit,
    });
  } catch (error) {
    console.error('[updateMarketingKit] Error:', error);
    if (req.file && req.file.path) await safeUnlink(req.file.path);
    return res.status(500).json({
      success: false,
      pesan: 'Gagal memperbarui marketing kit',
      ...(process.env.NODE_ENV === 'development' && { detail: error.message }),
    });
  }
};

/**
 * POST /api/marketing-kits/:id/download
 *
 * Mencatat download ke download_logs (audit trail) lalu menerbitkan tautan file
 * bertoken yang berlaku 60 detik. Client membuka tautan itu di tab baru.
 *
 * Validasi purpose wajib diisi sebelum membuat log download.
 */
exports.downloadMarketingKit = async (req, res) => {
  try {
    const { id } = req.params;
    const { purpose } = req.body;

    if (!purpose || !purpose.trim()) {
      return res.status(400).json({
        success: false,
        pesan: 'Alasan download (purpose) wajib diisi. Contoh: "Presentasi ke klien PT ABC"',
      });
    }

    const marketingKit = await MarketingKit.findByPk(id);
    if (!marketingKit) {
      return res.status(404).json({ success: false, pesan: 'Marketing kit tidak ditemukan' });
    }
    if (!marketingKit.cloudinary_public_id) {
      return res.status(500).json({ success: false, pesan: 'File tidak memiliki Public ID Cloudinary yang valid. Hubungi admin.' });
    }

    await DownloadLog.create({
      marketing_kit_id: id,
      user_id: req.user.id,
      purpose: purpose.trim(),
    });

    const token = issueFileAccessToken({ kitId: id, userId: req.user.id }, DOWNLOAD_URL_TTL_SECONDS);
    const fileUrl = `${req.protocol}://${req.get('host')}${req.baseUrl}/${id}/file?token=${encodeURIComponent(token)}`;

    return res.json({ success: true, file_url: fileUrl });
  } catch (error) {
    console.error('[downloadMarketingKit] Error:', error);
    return res.status(500).json({ success: false, pesan: 'Gagal mendownload marketing kit' });
  }
};

/**
 * Mengirim error untuk endpoint file. Endpoint ini dibuka lewat navigasi browser,
 * jadi browser (Accept: text/html) mendapat halaman pesan singkat, bukan JSON mentah.
 * Pesan selalu teks tetap dari kode ini, tidak pernah berisi input user.
 */
function sendFileError(req, res, status, message) {
  if (req.accepts(['json', 'html']) === 'html') {
    return res.status(status).type('html').send(
      '<!doctype html><html lang="id"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width, initial-scale=1"><title>SAKTI</title></head>' +
      '<body style="font-family:sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem">' +
      `<h1 style="font-size:1.25rem">File tidak dapat dibuka</h1><p>${message}</p></body></html>`
    );
  }
  return res.status(status).json({ success: false, pesan: message });
}

/**
 * GET /api/marketing-kits/:id/file?token=...
 *
 * Menyajikan file marketing kit. Otorisasi memakai token dari downloadMarketingKit,
 * bukan header Authorization, karena tab baru dibuka lewat navigasi browser.
 */
exports.streamMarketingKitFile = async (req, res) => {
  try {
    const { id } = req.params;
    const { token } = req.query;

    try {
      if (typeof token !== 'string' || !token) throw new Error('Token tidak ada');
      verifyFileAccessToken(token, id);
    } catch {
      return sendFileError(req, res, 401, 'Tautan file tidak valid atau sudah kedaluwarsa. Ulangi unduhan dari aplikasi.');
    }

    const marketingKit = await MarketingKit.findByPk(id);
    if (!marketingKit || !marketingKit.cloudinary_public_id) {
      return sendFileError(req, res, 404, 'File tidak ditemukan.');
    }

    const extension = path.extname(marketingKit.file_path || '') || '.pdf';
    const delivery = FILE_DELIVERY[extension.toLowerCase()];
    if (!delivery) {
      return sendFileError(req, res, 415, `Format file tidak didukung: ${extension}`);
    }

    const signedUrl = cloudinary.utils.private_download_url(
      marketingKit.cloudinary_public_id,
      extension.replace('.', ''),
      {
        ...cloudinaryFileOptions(marketingKit),
        expires_at: Math.floor(Date.now() / 1000) + DOWNLOAD_URL_TTL_SECONDS,
      }
    );

    const upstream = await fetch(signedUrl);
    if (!upstream.ok || !upstream.body) {
      console.error('[streamMarketingKitFile] Cloudinary menolak permintaan:', upstream.status, marketingKit.cloudinary_public_id);
      const status = upstream.status === 404 ? 404 : 502;
      return sendFileError(req, res, status, status === 404
        ? 'File tidak ditemukan di penyimpanan. Minta admin mengunggah ulang file ini.'
        : 'Penyimpanan file tidak dapat dihubungi. Coba lagi nanti.');
    }

    res.status(200);
    res.set({
      'Content-Type': delivery.mime,
      'Content-Disposition': buildContentDisposition(delivery.disposition, `${marketingKit.name}${extension}`),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    // CSP bawaan helmet (object-src 'none') membuat penampil PDF browser menolak menampilkan file.
    // Aman dilepas di sini: respons hanya berisi file biner dengan Content-Type tetap dan nosniff.
    res.removeHeader('Content-Security-Policy');
    const contentLength = upstream.headers.get('content-length');
    if (contentLength) res.set('Content-Length', contentLength);

    await pipeline(Readable.fromWeb(upstream.body), res);
  } catch (error) {
    console.error('[streamMarketingKitFile] Error:', error);
    if (res.headersSent) {
      res.destroy(error);
      return;
    }
    sendFileError(req, res, 500, 'Gagal membuka file marketing kit.');
  }
};

/**
 * DELETE /api/marketing-kits/:id
 *
 * Menghapus marketing kit dari database dan file dari Cloudinary.
 * Urutan: hapus Cloudinary dulu, lalu hapus record DB.
 * Jika Cloudinary gagal dihapus, tetap lanjutkan hapus DB (orphan file lebih baik dari data stale).
 */
exports.deleteMarketingKit = async (req, res) => {
  try {
    const marketingKit = await MarketingKit.findByPk(req.params.id);
    if (!marketingKit) {
      return res.status(404).json({ success: false, pesan: 'Marketing kit tidak ditemukan' });
    }

    if (marketingKit.cloudinary_public_id) {
      try {
        await cloudinary.uploader.destroy(marketingKit.cloudinary_public_id, cloudinaryFileOptions(marketingKit));
      } catch (cloudinaryErr) {
        console.warn('[deleteMarketingKit] Gagal hapus dari Cloudinary:', marketingKit.cloudinary_public_id, cloudinaryErr.message);
      }
    }

    const namaKit = marketingKit.name;
    await marketingKit.destroy();

    return res.json({
      success: true,
      pesan: `Marketing kit "${namaKit}" berhasil dihapus`,
    });
  } catch (error) {
    console.error('[deleteMarketingKit] Error:', error);
    return res.status(500).json({ success: false, pesan: 'Gagal menghapus marketing kit' });
  }
};