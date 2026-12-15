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

    async function ensureFiveDaysRecordsBatch(santriRows) {
      if (!santriRows || santriRows.length === 0) return;

      const chunkSize = 80;
      const existingMap = new Map();

      for (let i = 0; i < santriRows.length; i += chunkSize) {
        const chunk = santriRows.slice(i, i + chunkSize);
        const santriIds = chunk.map((r) => Number(r.id)).filter((id) => Number.isFinite(id) && id > 0);
        if (santriIds.length === 0) continue;

        const placeholders = santriIds.map(() => '?').join(',');
        const { results: existingRecs } = await db
          .prepare(`SELECT santri_id, day_num FROM daily_records WHERE santri_id IN (${placeholders})`)
          .bind(...santriIds)
          .all();

        for (const rec of (existingRecs || [])) {
          const sid = Number(rec.santri_id);
          if (!existingMap.has(sid)) existingMap.set(sid, new Set());
          existingMap.get(sid).add(Number(rec.day_num));
        }
      }

      const insertStmts = [];
      for (const row of santriRows) {
        const sid = Number(row.id);
        if (!Number.isFinite(sid) || sid <= 0) continue;
        const defaultUnit = Number(row.grade) === 1 ? 'halaman' : 'baris';
        const daysSet = existingMap.get(sid) || new Set();
        for (let d = 1; d <= 5; d++) {
          if (!daysSet.has(d)) {
            insertStmts.push(
              db
                .prepare(
                  `INSERT OR IGNORE INTO daily_records
                  (santri_id, day_num, attendance, s1_attendance, s2_attendance, s3_attendance,
                   behavior, behavior_note, s1_status, s3_status, s1_unit, s2_unit, s3_unit)
                  VALUES (?, ?, 'Hadir', 'Hadir', 'Hadir', 'Hadir',
                   'Fokus & Tertib', '', 'Tidak Setor', 'Tidak Murajaah', ?, ?, ?)`
                )
                .bind(sid, d, defaultUnit, defaultUnit, defaultUnit)
            );
          }
        }
      }

      for (let i = 0; i < insertStmts.length; i += 100) {
        await db.batch(insertStmts.slice(i, i + 100));
      }
    }

    try {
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

        const recordsBySantri = new Map();
        if (santriRows.length > 0) {
          await ensureFiveDaysRecordsBatch(santriRows);

          const santriIds = santriRows.map((r) => Number(r.id)).filter((id) => Number.isFinite(id) && id > 0);
          for (let i = 0; i < santriIds.length; i += 80) {
            const idChunk = santriIds.slice(i, i + 80);
            const placeholders = idChunk.map(() => '?').join(',');
            const recRes = await db
              .prepare(`SELECT * FROM daily_records WHERE santri_id IN (${placeholders}) ORDER BY day_num ASC`)
              .bind(...idChunk)
              .all();

            for (const r of (recRes.results || [])) {
              const sid = Number(r.santri_id);
              if (!recordsBySantri.has(sid)) recordsBySantri.set(sid, {});
              const rawS3Status = r.s3_status === 'Setor' ? 'Murajaah' : (r.s3_status || 'Tidak Murajaah');
              recordsBySantri.get(sid)[Number(r.day_num)] = {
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
          }
        }

        const santriList = santriRows.map((row) => ({
          id: Number(row.id),
          name: row.name,
          grade: Number(row.grade),
          targetJuz: row.target_juz,
          waliName: row.waliName,
          muhafizhName: row.muhafizhName,
          halaqahName: row.halaqahName,
          records: recordsBySantri.get(Number(row.id)) || {}
        }));

        let muhafizhList = [];
        let waliList = [];
        if (user.role === 'admin') {
          const [mRes, wRes] = await db.batch([
            db.prepare("SELECT id, username, full_name, halaqah_name FROM users WHERE role = 'muhafizh' ORDER BY id ASC"),
            db.prepare("SELECT id, username, full_name FROM users WHERE role = 'walisantri' ORDER BY id ASC")
          ]);
          muhafizhList = mRes.results || [];
          waliList = wRes.results || [];
        }

        return json({ success: true, loggedIn: true, user, santriList, muhafizhList, waliList });
      }

      if (action === 'save_day_records') {
        const day = Number(input.day || 1);
        const updates = input.updates || [];
        const stmts = [];

        for (const u of updates) {
          const rec = u.record || {};
          const s1 = rec.sesi1 || {};
          const s2 = rec.sesi2 || {};
          const s3 = rec.sesi3 || {};

          const s1Att = s1.attendance || rec.attendance || 'Hadir';
          const s2Att = s2.attendance || rec.attendance || 'Hadir';
          const s3Att = s3.attendance || rec.attendance || 'Hadir';
          const dayAtt = (s1Att === 'Hadir' || s2Att === 'Hadir' || s3Att === 'Hadir') ? 'Hadir' : s1Att;

          stmts.push(
            db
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
                rec.behavior || 'Fokus & Tertib', rec.behaviorNote || '',
                s1.status || 'Tidak Setor', s1.surah || '-', Number(s1.amount || 0), s1.unit || 'halaman', s1.predikat || 'Jayyid',
                s2.status || 'Tidak Setor', s2.surah || '-', Number(s2.amount || 0), s2.unit || 'halaman', s2.predikat || 'Jayyid',
                s3.status || 'Tidak Murajaah', s3.surah || '-', Number(s3.amount || 0), s3.unit || 'halaman',
                u.santriId, day
              )
          );
        }

        if (stmts.length > 0) {
          await db.batch(stmts);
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
        if (newId) {
          const defaultUnit = grade === 1 ? 'halaman' : 'baris';
          const dayStmts = [];
          for (let d = 1; d <= 5; d++) {
            dayStmts.push(
              db
                .prepare(
                  `INSERT OR IGNORE INTO daily_records
                  (santri_id, day_num, attendance, s1_attendance, s2_attendance, s3_attendance,
                   behavior, behavior_note, s1_status, s3_status, s1_unit, s2_unit, s3_unit)
                  VALUES (?, ?, 'Hadir', 'Hadir', 'Hadir', 'Hadir',
                   'Fokus & Tertib', '', 'Tidak Setor', 'Tidak Murajaah', ?, ?, ?)`
                )
                .bind(newId, d, defaultUnit, defaultUnit, defaultUnit)
            );
          }
          await db.batch(dayStmts);
        }
        return json({ success: true, message: `Santri ${name} berhasil didaftarkan!` });
      }

      if (action === 'update_grade') {
        await db.prepare('UPDATE santri SET grade = ? WHERE id = ?').bind(Number(input.grade), Number(input.santri_id)).run();
        return json({ success: true });
      }

      if (action === 'delete_santri') {
        await db.batch([
          db.prepare('DELETE FROM daily_records WHERE santri_id = ?').bind(Number(input.santri_id)),
          db.prepare('DELETE FROM santri WHERE id = ?').bind(Number(input.santri_id))
        ]);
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
