'use strict';
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const argon2 = require('argon2');
const { isStrongPassword } = require('../utils/validators');

/**
 * Password akun contoh TIDAK lagi di-hardcode di repo.
 *
 * - Jika env SEED_DEFAULT_PASSWORD diisi, nilai itu dipakai (wajib lolos aturan
 *   password kuat: min. 8 karakter, huruf besar, huruf kecil, angka, simbol).
 * - Jika kosong, dibuat password acak dan ditampilkan SEKALI di terminal.
 */
function resolveSeedPassword() {
  const fromEnv = process.env.SEED_DEFAULT_PASSWORD;
  if (fromEnv) {
    if (!isStrongPassword(fromEnv)) {
      throw new Error('SEED_DEFAULT_PASSWORD terlalu lemah. Minimal 8 karakter dengan huruf besar, huruf kecil, angka, dan simbol.');
    }
    return fromEnv;
  }
  const generated = `Sk!${crypto.randomBytes(12).toString('base64url')}9a`;
  console.log('\n[seed:users] SEED_DEFAULT_PASSWORD tidak diisi. Password acak untuk semua akun contoh:');
  console.log(`[seed:users] ${generated}`);
  console.log('[seed:users] Simpan sekarang; password ini tidak ditampilkan lagi.\n');
  return generated;
}

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const hashedPassword = await argon2.hash(resolveSeedPassword());
    
    await queryInterface.bulkInsert('users', [
      {
        id: uuidv4(),
        full_name: 'Admin Utama',
        email: 'admin@sucofindo.co.id',
        password: hashedPassword,
        role: 'admin',
        unit_kerja_id: null,
        is_active: true,
        is_verified: true,
        created_at: new Date(),
        updated_at: new Date(),
      },
      {
        id: uuidv4(),
        full_name: 'Manajer SBU Digital',
        email: 'manager.digital@sucofindo.co.id',
        password: hashedPassword,
        role: 'management',
        unit_kerja_id: (await queryInterface.sequelize.query(`SELECT id FROM units WHERE code='SBU-D'`, { type: Sequelize.QueryTypes.SELECT }))[0]?.id,
        is_active: true,
        is_verified: true,
        created_at: new Date(),
        updated_at: new Date(),
      },
      {
        id: uuidv4(),
        full_name: 'Viewer Test',
        email: 'viewer@sucofindo.co.id',
        password: hashedPassword,
        role: 'viewer',
        unit_kerja_id: (await queryInterface.sequelize.query(`SELECT id FROM units WHERE code='PPK-JKT'`, { type: Sequelize.QueryTypes.SELECT }))[0]?.id,
        is_active: true,
        is_verified: true,
        created_at: new Date(),
        updated_at: new Date(),
      }
    ]);
  },

  down: async (queryInterface, Sequelize) => {
    await queryInterface.bulkDelete('users', null, {});
  }
};