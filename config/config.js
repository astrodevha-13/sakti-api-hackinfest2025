/**
 * config/config.js
 *
 * Satu-satunya sumber konfigurasi database SAKTI.
 * Dibaca oleh dua pihak:
 *   1. models/index.js  -> koneksi runtime aplikasi
 *   2. sequelize-cli    -> db:migrate dan db:seed
 *
 * Database: PostgreSQL (Supabase di production, Postgres lokal di development).
 * Koneksi memakai satu connection string DATABASE_URL.
 *
 * ENVIRONMENT VARIABLES
 *   DATABASE_URL  postgresql://user:password@host:port/dbname (wajib)
 *   DB_SSL        "true" untuk Supabase/cloud, "false" untuk Postgres lokal
 *   DB_SSL_CA     (opsional) isi sertifikat CA Supabase dalam format PEM.
 *                 Jika diisi, sertifikat server diverifikasi penuh.
 *   DB_POOL_MAX   (opsional) jumlah koneksi maksimum per instance, default 5
 */

require('dotenv').config({ quiet: true });

/**
 * Membangun opsi SSL untuk driver pg.
 * Supabase mewajibkan koneksi terenkripsi dari luar jaringannya.
 *
 * @returns {object|undefined} dialectOptions untuk Sequelize
 */
function buildDialectOptions() {
  if (process.env.DB_SSL !== 'true') return undefined;

  const ca = process.env.DB_SSL_CA;
  return {
    ssl: ca
      ? { require: true, rejectUnauthorized: true, ca }
      : { require: true, rejectUnauthorized: false },
  };
}

const baseConfig = {
  use_env_variable: 'DATABASE_URL',
  dialect: 'postgres',
  dialectOptions: buildDialectOptions(),
  logging: false,
  pool: {
    max: Number(process.env.DB_POOL_MAX) || 5,
    min: 0,
    acquire: 30000,
    idle: 10000,
  },
  define: {
    underscored: true,
    timestamps: true,
  },
  // Tabel riwayat migrasi & seeder milik sequelize-cli
  migrationStorageTableName: 'sequelize_meta',
  seederStorage: 'sequelize',
  seederStorageTableName: 'sequelize_data',
};

module.exports = {
  development: { ...baseConfig, logging: process.env.DB_LOGGING === 'true' ? console.log : false },
  test: { ...baseConfig },
  production: { ...baseConfig },
};
