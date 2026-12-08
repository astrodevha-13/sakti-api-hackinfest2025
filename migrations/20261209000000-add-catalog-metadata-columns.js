'use strict';

/**
 * Menambah kolom metadata katalog yang ada di skema lama (MySQL) agar backup data
 * bisa di-insert apa adanya ke Postgres.
 *
 * Aman untuk data dan kode yang sudah berjalan:
 * - Semua kolom nullable atau punya default, jadi baris lama tetap valid.
 * - Idempotent: kolom yang sudah ada dilewati (mis. sudah ditambah manual di Supabase).
 * - Satu transaksi: gagal di tengah jalan tidak meninggalkan skema setengah jadi.
 *
 * Catatan insert dari dump MySQL: is_active bertipe boolean, tulis true/false (bukan 1/0).
 * Model Sequelize sengaja tidak mendeklarasikan kolom ini karena aplikasi tidak memakainya.
 */
const buildColumns = (Sequelize) => ({
  portfolios: {
    code:        { type: Sequelize.STRING(50), allowNull: true },
    description: { type: Sequelize.TEXT,       allowNull: true },
    is_active:   { type: Sequelize.BOOLEAN,    allowNull: false, defaultValue: true },
  },
  sub_portfolios: {
    description: { type: Sequelize.TEXT,       allowNull: true },
    is_active:   { type: Sequelize.BOOLEAN,    allowNull: false, defaultValue: true },
  },
});

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      for (const [table, columns] of Object.entries(buildColumns(Sequelize))) {
        const existing = await queryInterface.describeTable(table);
        for (const [name, definition] of Object.entries(columns)) {
          if (!existing[name]) {
            await queryInterface.addColumn(table, name, definition, { transaction });
          }
        }
      }
    });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      for (const [table, columns] of Object.entries(buildColumns(Sequelize))) {
        const existing = await queryInterface.describeTable(table);
        for (const name of Object.keys(columns)) {
          if (existing[name]) {
            await queryInterface.removeColumn(table, name, { transaction });
          }
        }
      }
    });
  },
};
