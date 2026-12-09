export default {
  async fetch(request, env) {
    const db = env.DB;
    const url = new URL(request.url);
    const action = url.searchParams.get('action') || '';

    const json = (data, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Access-Control-Allow-Origin': '*'
        }
      });

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': '*' } });
    }

    if (!db) {
      return json({ success: false, message: 'Binding DB belum terbaca di Worker.' }, 500);
    }

    let input = {};
    if (request.method === 'POST') {
      try {
        input = await request.json();
      } catch {
        input = {};
      }
    }

    // Pastikan kolom presensi per halaqah tersedia di tabel daily_records
    async function ensureSchemaColumns() {
      const cols = [
        "ALTER TABLE daily_records ADD COLUMN s1_attendance TEXT DEFAULT 'Hadir'",
        "ALTER TABLE daily_records ADD COLUMN s2_attendance TEXT DEFAULT 'Hadir'",
        "ALTER TABLE daily_records ADD COLUMN s3_attendance TEXT DEFAULT 'Hadir'"
      ];
      for (const sql of cols) {
        try {
          await db.prepare(sql).run();
        } catch {
          // Abaikan jika kolom sudah ada
        }
      }
    }

    async function ensureFiveDaysRecords(santriId, grade) {
      const defaultUnit = Number(grade) === 1 ? 'halaman' : 'baris';
      const { results } = await db
        .prepare('SELECT day_num FROM daily_records WHERE santri_id = ?')
        .bind(santriId)
        .all();
      const existingDays = new Set(results.map((r) => Number(r.day_num)));

      for (let d = 1; d <= 5; d++) {
        if (!existingDays.has(d)) {
          await db
            .prepare(
              `INSERT OR IGNORE INTO daily_records
              (santri_id, day_num, attendance, s1_attendance, s2_attendance, s3_attendance,
               behavior, behavior_note, s1_status, s3_status, s1_unit, s2_unit, s3_unit)
              VALUES (?, ?, 'Hadir', 'Hadir', 'Hadir', 'Hadir',
               'Fokus & Tertib', '', 'Tidak Setor', 'Tidak Murajaah', ?, ?, ?)`
            )
            .bind(santriId, d, defaultUnit, defaultUnit, defaultUnit)
            .run();
        }
      }
    }

    try {
      await ensureSchemaColumns();

      if (action === 'login') {
        const username = String(input.username || '').trim();
        const password = String(input.password || '').trim();
        const role = String(input.role || '').trim();

        const user = await db
          .prepare('SELECT id, username, password, role, full_name, halaqah_name FROM users WHERE LOWER(username) = LOWER(?) AND role = ? LIMIT 1')
          .bind(username, role)
          .first();

        if (user && String(user.password).trim() === password) {
          const { password: _, ...safeUser } = user;
          return json({ success: true, user: safeUser });
        }

        return json({
          success: false,
          message: user ? 'Password salah!' : 'Akun tidak ditemukan di database D1!'
        });
      }

      if (action === 'get_state') {
        const userId = Number(url.searchParams.get('user_id') || 0);
        if (!userId) return json({ success: false, loggedIn: false });

        const user = await db
          .prepare('SELECT id, username, role, full_name, halaqah_name FROM users WHERE id = ?')
          .bind(userId)
          .first();

        if (!user) return json({ success: false, loggedIn: false });

        const baseQuery = `
          SELECT s.*, u_wali.full_name AS waliName, u_muh.full_name AS muhafizhName, u_muh.halaqah_name AS halaqahName
          FROM santri s
          JOIN users u_wali ON s.wali_id = u_wali.id
          JOIN users u_muh ON s.muhafizh_id = u_muh.id
        `;

        let santriRows = [];
        if (user.role === 'muhafizh') {
          const res = await db.prepare(baseQuery + ' WHERE s.muhafizh_id = ? ORDER BY s.id ASC').bind(user.id).all();
          santriRows = res.results || [];
        } else if (user.role === 'walisantri') {
          const res = await db.prepare(baseQuery + ' WHERE s.wali_id = ? ORDER BY s.id ASC').bind(user.id).all();
          santriRows = res.results || [];
        } else {
          const res = await db.prepare(baseQuery + ' ORDER BY s.id ASC').all();
          santriRows = res.results || [];
        }

        const santriList = [];
        for (const row of santriRows) {
          await ensureFiveDaysRecords(row.id, row.grade);
          const recRes = await db.prepare('SELECT * FROM daily_records WHERE santri_id = ? ORDER BY day_num ASC').bind(row.id).all();
          const formattedRecords = {};
          for (const r of (recRes.results || [])) {
            const rawS3Status = r.s3_status === 'Setor' ? 'Murajaah' : (r.s3_status || 'Tidak Murajaah');
            formattedRecords[Number(r.day_num)] = {
              attendance: r.attendance || 'Hadir',
              behavior: r.behavior || 'Fokus & Tertib',
              behaviorNote: r.behavior_note || '',
              sesi1: {
                attendance: r.s1_attendance || r.attendance || 'Hadir',
                status: r.s1_status || 'Tidak Setor',
                surah: r.s1_surah || '-',
                amount: Number(r.s1_amount || 0),
                unit: r.s1_unit || 'halaman',
                predikat: r.s1_predikat || 'Jayyid'
              },
              sesi2: {
                attendance: r.s2_attendance || r.attendance || 'Hadir',
                status: r.s2_status || 'Tidak Setor',
                surah: r.s2_surah || '-',
                amount: Number(r.s2_amount || 0),
                unit: r.s2_unit || 'halaman',
                predikat: r.s2_predikat || 'Jayyid'
              },
              sesi3: {
                attendance: r.s3_attendance || r.attendance || 'Hadir',
                status: rawS3Status,
                surah: r.s3_surah || '-',
                amount: Number(r.s3_amount || 0),
                unit: r.s3_unit || 'halaman'
              }
            };
          }
          santriList.push({
            id: Number(row.id),
            name: row.name,
            grade: Number(row.grade),
            targetJuz: row.target_juz,
            waliName: row.waliName,
            muhafizhName: row.muhafizhName,
            halaqahName: row.halaqahName,
            records: formattedRecords
          });
        }

        let muhafizhList = [];
        let waliList = [];
        if (user.role === 'admin') {
          const mRes = await db.prepare("SELECT id, username, full_name, halaqah_name FROM users WHERE role = 'muhafizh' ORDER BY id ASC").all();
          const wRes = await db.prepare("SELECT id, username, full_name FROM users WHERE role = 'walisantri' ORDER BY id ASC").all();
          muhafizhList = mRes.results || [];
          waliList = wRes.results || [];
        }

        return json({ success: true, loggedIn: true, user, santriList, muhafizhList, waliList });
      }

      if (action === 'save_day_records') {
        const day = Number(input.day || 1);
        for (const u of (input.updates || [])) {
          const rec = u.record;
          const s1Att = rec.sesi1?.attendance || rec.attendance || 'Hadir';
          const s2Att = rec.sesi2?.attendance || rec.attendance || 'Hadir';
          const s3Att = rec.sesi3?.attendance || rec.attendance || 'Hadir';
          const dayAtt = (s1Att === 'Hadir' || s2Att === 'Hadir' || s3Att === 'Hadir') ? 'Hadir' : s1Att;

          await db
            .prepare(
              `UPDATE daily_records SET
                attendance = ?, s1_attendance = ?, s2_attendance = ?, s3_attendance = ?,
                behavior = ?, behavior_note = ?,
                s1_status = ?, s1_surah = ?, s1_amount = ?, s1_unit = ?, s1_predikat = ?,
                s2_status = ?, s2_surah = ?, s2_amount = ?, s2_unit = ?, s2_predikat = ?,
                s3_status = ?, s3_surah = ?, s3_amount = ?, s3_unit = ?
              WHERE santri_id = ? AND day_num = ?`
            )
            .bind(
              dayAtt, s1Att, s2Att, s3Att,
              rec.behavior, rec.behaviorNote || '',
              rec.sesi1.status, rec.sesi1.surah, rec.sesi1.amount, rec.sesi1.unit, rec.sesi1.predikat,
              rec.sesi2.status, rec.sesi2.surah, rec.sesi2.amount, rec.sesi2.unit, rec.sesi2.predikat,
              rec.sesi3.status, rec.sesi3.surah, rec.sesi3.amount, rec.sesi3.unit,
              u.santriId, day
            )
            .run();
        }
        return json({ success: true, message: `Setoran & presensi Hari ke-${day} berhasil disimpan ke Cloud!` });
      }

      if (action === 'add_user') {
        const role = input.role || '';
        const fullName = String(input.full_name || '').trim();
        const username = String(input.username || '').trim();
        const password = String(input.password || '').trim();
        const halaqah = String(input.halaqah_name || 'Halaqah Abu Bakar Ash-Shiddiq').trim();
        if (!['muhafizh', 'walisantri'].includes(role) || !fullName || !username || !password) {
          return json({ success: false, message: 'Lengkapi semua kolom wajib!' });
        }
        try {
          await db
            .prepare('INSERT INTO users (username, password, role, full_name, halaqah_name) VALUES (?, ?, ?, ?, ?)')
            .bind(username, password, role, fullName, halaqah)
            .run();
          return json({ success: true, message: `Akun ${fullName} berhasil dibuat!` });
        } catch {
          return json({ success: false, message: 'Username sudah digunakan!' });
        }
      }

      if (action === 'add_santri') {
        const name = String(input.name || '').trim();
        const grade = Number(input.grade || 1);
        const targetJuz = String(input.target_juz || 'Juz 30').trim();
        const muhafizhId = Number(input.muhafizh_id || 0);
        const waliId = Number(input.wali_id || 0);
        if (!name || !muhafizhId || !waliId) {
          return json({ success: false, message: 'Pilih nama santri, muhafizh, dan wali santri!' });
        }
        const res = await db
          .prepare('INSERT INTO santri (name, grade, target_juz, muhafizh_id, wali_id) VALUES (?, ?, ?, ?, ?)')
          .bind(name, grade, targetJuz, muhafizhId, waliId)
          .run();
        const newId = res.meta?.last_row_id;
        if (newId) await ensureFiveDaysRecords(newId, grade);
        return json({ success: true, message: `Santri ${name} berhasil didaftarkan!` });
      }

      if (action === 'update_grade') {
        await db.prepare('UPDATE santri SET grade = ? WHERE id = ?').bind(Number(input.grade), Number(input.santri_id)).run();
        return json({ success: true });
      }

      if (action === 'delete_santri') {
        await db.prepare('DELETE FROM daily_records WHERE santri_id = ?').bind(Number(input.santri_id)).run();
        await db.prepare('DELETE FROM santri WHERE id = ?').bind(Number(input.santri_id)).run();
        return json({ success: true, message: 'Santri berhasil dihapus.' });
      }

      if (action === 'delete_user') {
        await db.prepare("DELETE FROM users WHERE id = ? AND role != 'admin'").bind(Number(input.user_id)).run();
        return json({ success: true, message: 'Akun pengguna berhasil dihapus.' });
      }

      return env.ASSETS ? env.ASSETS.fetch(request) : json({ success: false, message: 'Endpoint tidak ditemukan.' }, 404);
    } catch (err) {
      return json({ success: false, message: 'Server Error: ' + err.message }, 500);
    }
  }
};
