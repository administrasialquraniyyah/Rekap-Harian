/**
 * ==============================================================================
 * CORE BANKING SYSTEM (IMPAY) CLOUD WORKER - REKAP HARIAN AL-QUR'ANIYYAH
 * ==============================================================================
 * Mengambil transaksi pembayaran SPP dari Core Banking System:
 *   https://alquraniyah.impay.website/cbs/home#!
 *   (Menu: LAPORAN -> SIMPANAN -> LAPORAN TRANSAKSI TABUNGAN)
 *
 * Environment Variables (di GitHub Actions / .env):
 *   SUPABASE_URL               : URL Supabase Project
 *   SUPABASE_SERVICE_ROLE_KEY  : Service Role Key Supabase
 *   CBS_URL                    : Default https://alquraniyah.impay.website/cbs/home#!
 *   CBS_USERNAME               : Username login CBS (disimpan di GitHub Secrets)
 *   CBS_PASSWORD               : Password login CBS (disimpan di GitHub Secrets)
 *   HEADLESS                   : 'true' (default)
 * ==============================================================================
 */

import { chromium } from 'playwright';
import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import {
  normalizeName,
  parseCurrency,
  detectSppMonth,
  parseBpiDateToYMD,
  getMonthNameFromYMD,
  getTodayWIB,
} from './bpi_sync.mjs';

dotenv.config();

const DEFAULT_FALLBACK_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImlyeWVvc3hmcGVlZWVleXpvbnNhIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTIxMTMyODYsImV4cCI6MjEwNzY4OTI4Nn0.tp1HgSpFp6Poj7zd65kA_0cPz3avtoqt8kPSmdFAduY';
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://iryeosxfpeeeeeyzonsa.supabase.co';
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY || process.env.VITE_SUPABASE_ANON_KEY || DEFAULT_FALLBACK_KEY;

const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: false },
});

export async function scrapeCbsTransactions() {
  const cbsUrl = process.env.CBS_URL || 'https://alquraniyah.impay.website/cbs/home#!';
  const username = process.env.CBS_USERNAME;
  const password = process.env.CBS_PASSWORD;
  const isHeadless = (process.env.HEADLESS || 'true').toLowerCase() === 'true';

  if (!username || !password) {
    throw new Error('CBS_USERNAME atau CBS_PASSWORD belum diset di GitHub Secrets / .env.');
  }

  console.log(`\n🌐 Membuka browser Playwright (${isHeadless ? 'Headless' : 'Headed'})...`);
  const browser = await chromium.launch({
    headless: isHeadless,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  const context = await browser.newContext({
    viewport: { width: 1366, height: 768 },
  });
  const page = await context.newPage();
  const transactions = [];

  try {
    console.log(`📍 Mengakses: ${cbsUrl}`);
    await page.goto(cbsUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForSelector('#SYSUSER_NAMA, input[name="SYSUSER_NAMA"], table tbody tr', { timeout: 30000 }).catch(() => {});

    const loginInput = await page.$('#SYSUSER_NAMA, input[name="SYSUSER_NAMA"]');
    if (loginInput) {
      console.log('🔑 Terdeteksi halaman login Core Banking System. Memasukkan kredensial...');
      await loginInput.fill(username);
      await page.fill('#SYSUSER_PASSW, input[name="SYSUSER_PASSW"]', password);

      const submitBtn = await page.$('button[type="submit"]:has-text("Log in"), button[type="submit"]');
      if (!submitBtn) throw new Error('Tombol Log in tidak ditemukan.');

      await Promise.all([
        page.waitForNavigation({ waitUntil: 'networkidle', timeout: 30000 }).catch(() => {}),
        submitBtn.click(),
      ]);
      await page.waitForTimeout(2000);

      if (page.url().includes('/login')) {
        throw new Error('Login CBS gagal (masih di halaman /login). Periksa CBS_USERNAME & CBS_PASSWORD.');
      }
      console.log(`✅ Berhasil login ke CBS: ${page.url()}`);
    }

    // Navigasi menu: LAPORAN -> SIMPANAN -> LAPORAN TRANSAKSI TABUNGAN
    console.log('📂 Membuka menu LAPORAN -> SIMPANAN -> LAPORAN TRANSAKSI TABUNGAN...');
    await page.getByText('LAPORAN', { exact: true }).first().click();
    await page.waitForTimeout(500);
    // Klik SIMPANAN yang berada di dalam menu LAPORAN (biasanya yang terakhir/terlihat)
    const simpananMenus = page.locator('a').filter({ hasText: /^\s*SIMPANAN\s*$/ });
    const simCount = await simpananMenus.count();
    for (let i = simCount - 1; i >= 0; i--) {
      if (await simpananMenus.nth(i).isVisible()) {
        await simpananMenus.nth(i).click();
        break;
      }
    }
    await page.waitForTimeout(500);
    await page.getByText('LAPORAN TRANSAKSI TABUNGAN', { exact: true }).first().click();
    await page.waitForTimeout(1500);

    // Klik tombol Proses untuk memuat data transaksi hari ini
    const prosesBtn = page.locator('button:has-text("Proses")').first();
    if (await prosesBtn.isVisible().catch(() => false)) {
      await prosesBtn.click();
      await page.waitForTimeout(2500);
    }

    // Ubah Tampilkan ke jumlah maksimal jika tersedia (e.g. 100)
    const lengthSelect = page.locator('select[name*="length"], .dataTables_length select').first();
    if (await lengthSelect.isVisible().catch(() => false)) {
      await lengthSelect.selectOption({ index: 3 }).catch(() => {});
      await page.waitForTimeout(1500);
    }

    const rows = await page.$$('table tbody tr');
    console.log(`📊 Ditemukan ${rows.length} baris di tabel Transaksi Tabungan.`);

    for (let i = 0; i < rows.length; i++) {
      const cols = await rows[i].$$eval('td', els => els.map(el => (el.innerText || '').trim()));
      // Kolom CBS Transaksi Tabungan:
      // 0: Tanggal (01 Jan 2027 03:51:23)
      // 1: Nomor Rekening
      // 2: Jenis Rekening (e.g. IURAN SPP JANUARI 26/27, SIMPANAN WAJIB)
      // 3: No Induk (NIS)
      // 4: Nama Anggota
      // 5: Unit, 6: Kelas, 7: Jurusan
      // 8: No Kuitansi (e.g. 001-01-27-00001)
      // 9: Setor (Nominal)
      if (cols.length >= 10) {
        const jenisRekening = cols[2] || '';
        // Hanya tarik transaksi pembayaran SPP (abaikan SIMPANAN WAJIB)
        if (!jenisRekening.toUpperCase().includes('SPP')) continue;

        const rawDate = cols[0] || getTodayWIB();
        const accountNo = cols[1] || '';
        const nis = cols[3] || '';
        const studentName = cols[4] || '';
        const receiptNo = cols[8] || `CBS-ROW-${i + 1}`;
        const amount = parseCurrency(cols[9] || '0');

        if (!studentName || amount <= 0) continue;

        transactions.push({
          cbsRef: accountNo ? `${receiptNo}-${accountNo}` : receiptNo,
          paymentDate: parseBpiDateToYMD(rawDate),
          nis,
          studentIdentifier: studentName,
          amount,
          notes: `${jenisRekening} (Kuitansi: ${receiptNo})`,
        });
      }
    }
  } finally {
    await browser.close();
    console.log('🔒 Browser ditutup.');
  }

  return transactions;
}

export async function syncCbsToSupabase(transactions) {
  console.log(`\n🔄 Memulai sinkronisasi ${transactions.length} transaksi SPP dari CBS ke Supabase...`);

  const { data: activeYear, error: ayErr } = await supabase
    .from('academic_years')
    .select('id, name')
    .eq('status', 'active')
    .limit(1)
    .single();
  if (ayErr || !activeYear) throw new Error('Tahun ajaran aktif tidak ditemukan.');

  const { data: sppCats } = await supabase
    .from('billing_categories')
    .select('id, name')
    .ilike('name', '%spp%')
    .limit(1);
  const sppCatId = sppCats?.[0]?.id;
  if (!sppCatId) throw new Error('Kategori SPP tidak ditemukan.');

  const { data: allStudents, error: stdErr } = await supabase
    .from('students')
    .select('id, nis, full_name');
  if (stdErr) throw stdErr;

  const nisIndex = new Map();
  const nameIndex = new Map();
  (allStudents || []).forEach(s => {
    if (s.nis) nisIndex.set(String(s.nis).trim(), s);
    nameIndex.set(normalizeName(s.full_name), s);
  });

  let totalSuccess = 0;
  let totalSkipped = 0;
  let totalUnmatched = 0;
  let totalErrors = 0;

  for (const trx of transactions) {
    const trxNumber = `CBS-${trx.cbsRef.trim()}`;

    const { data: existingPmt } = await supabase
      .from('payments')
      .select('id')
      .eq('transaction_number', trxNumber)
      .maybeSingle();

    if (existingPmt) {
      totalSkipped++;
      continue;
    }

    let matchedStudent = trx.nis ? nisIndex.get(String(trx.nis).trim()) : null;
    if (!matchedStudent && trx.studentIdentifier) {
      const clean = normalizeName(trx.studentIdentifier);
      matchedStudent = nameIndex.get(clean);
      if (!matchedStudent) {
        for (const [normName, std] of nameIndex.entries()) {
          if (normName.includes(clean) || clean.includes(normName)) {
            matchedStudent = std;
            break;
          }
        }
      }
    }

    if (!matchedStudent) {
      console.warn(`⚠️ [UNMATCHED] ${trx.studentIdentifier} (NIS: ${trx.nis})`);
      totalUnmatched++;
      continue;
    }

    try {
      const detectedMonth = detectSppMonth(trx.notes) || getMonthNameFromYMD(trx.paymentDate);
      const { data: existingBill } = await supabase
        .from('bills')
        .select('id, amount')
        .eq('student_id', matchedStudent.id)
        .eq('academic_year_id', activeYear.id)
        .eq('category_id', sppCatId)
        .eq('billing_period', detectedMonth)
        .maybeSingle();

      let targetBillId = existingBill?.id;
      let billAmount = Number(existingBill?.amount || trx.amount);

      if (!targetBillId) {
        const { data: newBill, error: bErr } = await supabase
          .from('bills')
          .insert([{
            student_id: matchedStudent.id,
            academic_year_id: activeYear.id,
            category_id: sppCatId,
            billing_period: detectedMonth,
            amount: trx.amount,
            status: 'Belum Dibayar',
            description: `SPP Bulan ${detectedMonth || ''}`.trim(),
          }])
          .select()
          .single();
        if (bErr) throw bErr;
        targetBillId = newBill.id;
      }

      const { data: payment, error: pErr } = await supabase
        .from('payments')
        .insert([{
          transaction_number: trxNumber,
          student_id: matchedStudent.id,
          payment_date: trx.paymentDate,
          amount: trx.amount,
          payment_method: 'Core Banking (Impay)',
          notes: `[Auto-Sync CBS] ${trx.notes}`,
          created_by: 'Cloud Worker CBS',
          status: 'valid',
        }])
        .select()
        .single();
      if (pErr) throw pErr;

      const { error: paErr } = await supabase
        .from('payment_allocations')
        .insert([{ payment_id: payment.id, bill_id: targetBillId, allocated_amount: trx.amount }]);
      if (paErr) throw paErr;

      const finalStatus = trx.amount >= billAmount ? 'Lunas' : 'Belum Lunas';
      await supabase
        .from('bills')
        .update({ status: finalStatus, updated_at: new Date().toISOString() })
        .eq('id', targetBillId);

      console.log(`✅ [BERHASIL] ${trxNumber} -> ${matchedStudent.full_name} (Rp${trx.amount.toLocaleString('id-ID')})`);
      totalSuccess++;
    } catch (err) {
      console.error(`❌ [ERROR] ${trxNumber}:`, err.message);
      totalErrors++;
    }
  }

  try {
    await supabase.from('audit_logs').insert([{
      user_id: 'cbs-cloud-worker',
      action: 'IMPORT',
      entity_type: 'CBS_IMPAY_SYNC',
      entity_id: `CBS-SYNC-${Date.now()}`,
      new_data: { totalSuccess, totalSkipped, totalUnmatched, totalErrors, sync_date: getTodayWIB() },
    }]);
  } catch {
    // Abaikan jika gagal menulis audit log
  }

  console.log(`\n📊 Rekap CBS: Berhasil=${totalSuccess}, Duplikat=${totalSkipped}, TakCocok=${totalUnmatched}, Error=${totalErrors}`);
}

async function main() {
  console.log('╔════════════════════════════════════════════════════╗');
  console.log('║   CORE BANKING (IMPAY) TO SUPABASE CLOUD WORKER    ║');
  console.log('╚════════════════════════════════════════════════════╝');
  const transactions = await scrapeCbsTransactions();
  if (transactions.length === 0) {
    console.log('ℹ️ Tidak ada transaksi SPP baru di CBS.');
    return;
  }
  await syncCbsToSupabase(transactions);
}

if (process.argv[1]?.endsWith('cbs_sync.mjs')) {
  main().catch((err) => {
    console.error('💥 Fatal Error CBS:', err);
    process.exit(1);
  });
}
