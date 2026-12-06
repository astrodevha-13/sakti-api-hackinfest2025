/**
 * constants/roles.js
 *
 * Satu sumber daftar role SAKTI. Semua validasi role (registrasi, permintaan
 * perubahan, manajemen user oleh admin, model User) membaca dari sini.
 */

const ROLES = Object.freeze({
  ADMIN: 'admin',
  MANAGEMENT: 'management',
  VIEWER: 'viewer',
});

/** Semua role yang dikenal sistem (dipakai admin saat membuat/mengubah user) */
const ALL_ROLES = Object.freeze(Object.values(ROLES));

/** Role yang boleh dipilih lewat registrasi publik. Admin hanya dibuat oleh admin. */
const REGISTRABLE_ROLES = Object.freeze([ROLES.MANAGEMENT, ROLES.VIEWER]);

/** Role yang boleh diajukan user lewat change request. Admin tidak bisa diminta. */
const REQUESTABLE_ROLES = Object.freeze([ROLES.MANAGEMENT, ROLES.VIEWER]);

module.exports = {
  ROLES,
  ALL_ROLES,
  REGISTRABLE_ROLES,
  REQUESTABLE_ROLES,
};
