'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('units', {
      id: {
        type: Sequelize.UUID,
        primaryKey: true,
        allowNull: false,
      },
      name: {
        type: Sequelize.STRING(100),
        allowNull: false
      },
      type: {
        type: Sequelize.ENUM('sbu', 'ppk', 'cabang', 'unit', 'divisi', 'lainnya'),
        allowNull: false
      },
      code: {
        type: Sequelize.STRING(20),
        unique: true,
        allowNull: true
      },
      created_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.fn('NOW')
      },
      updated_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.fn('NOW')
      }
    });

    // Additional indexes
    await queryInterface.addIndex('units', ['type']);
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.dropTable('units');
  }
};