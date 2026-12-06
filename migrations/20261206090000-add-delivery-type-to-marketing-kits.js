'use strict';

/**
 * Menambahkan kolom delivery_type ke marketing_kits.
 *
 * File marketing kit lama diunggah sebagai tipe 'upload' (URL publik).
 * File baru diunggah sebagai 'authenticated' sehingga hanya bisa diunduh
 * lewat signed URL dari endpoint download (yang mencatat download_logs).
 * Default 'upload' menjaga baris lama, termasuk data hasil import backup,
 * tetap bisa diunduh.
 */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('marketing_kits', 'delivery_type', {
      type: Sequelize.STRING(20),
      allowNull: false,
      defaultValue: 'upload',
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('marketing_kits', 'delivery_type');
  },
};
