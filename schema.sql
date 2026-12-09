DROP TABLE IF EXISTS daily_records;
DROP TABLE IF EXISTS santri;
DROP TABLE IF EXISTS users;

CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin', 'muhafizh', 'walisantri')),
  full_name TEXT NOT NULL,
  halaqah_name TEXT DEFAULT 'Halaqah Abu Bakar Ash-Shiddiq',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE santri (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  grade INTEGER NOT NULL DEFAULT 1,
  target_juz TEXT DEFAULT 'Juz 30',
  muhafizh_id INTEGER NOT NULL,
  wali_id INTEGER NOT NULL,
  FOREIGN KEY (muhafizh_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (wali_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE daily_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  santri_id INTEGER NOT NULL,
  day_num INTEGER NOT NULL,
  attendance TEXT DEFAULT 'Hadir',
  behavior TEXT DEFAULT 'Fokus & Tertib',
  behavior_note TEXT DEFAULT '',
  s1_status TEXT DEFAULT 'Tidak Setor',
  s1_surah TEXT DEFAULT '-',
  s1_amount REAL DEFAULT 0,
  s1_unit TEXT DEFAULT 'halaman',
  s1_predikat TEXT DEFAULT 'Jayyid',
  s2_status TEXT DEFAULT 'Tidak Setor',
  s2_surah TEXT DEFAULT '-',
  s2_amount REAL DEFAULT 0,
  s2_unit TEXT DEFAULT 'halaman',
  s2_predikat TEXT DEFAULT 'Jayyid',
  s3_status TEXT DEFAULT 'Tidak Setor',
  s3_surah TEXT DEFAULT '-',
  s3_amount REAL DEFAULT 0,
  s3_unit TEXT DEFAULT 'halaman',
  UNIQUE(santri_id, day_num),
  FOREIGN KEY (santri_id) REFERENCES santri(id) ON DELETE CASCADE
);

-- Akun awal Admin
INSERT INTO users (username, password, role, full_name, halaqah_name) VALUES
('admin', 'admin123', 'admin', 'Administrator Ma''had', 'PTQT Madinatul Qur''an Depok');