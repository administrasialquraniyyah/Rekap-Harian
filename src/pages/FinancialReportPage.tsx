import React, { useState, useEffect } from 'react';
import {
  BarChart3,
  Calendar,
  Download,
  Filter,
  FileSpreadsheet,
  TrendingUp,
  Receipt,
  Users,
  AlertCircle,
  CheckCircle2,
  Building2,
  RefreshCw
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { SPP_MONTHS } from '../services/billingService';
import { localStore } from '../services/dataStore';
import * as XLSX from 'xlsx';
import { getFoundationConsolidatedSummary, FoundationUnitFinancialSummary, SDIT_PORTAL_URL } from '../lib/crossDatabase';

export const FinancialReportPage: React.FC = () => {
  const { selectedAcademicYearId, selectedAcademicYear, showToast, refreshKey } = useApp();

  const [activeReportTab, setActiveReportTab] = useState<'monthly' | 'categories' | 'units' | 'foundation'>('monthly');
  const [foundationData, setFoundationData] = useState<{
    units: FoundationUnitFinancialSummary[];
    grandTotal: {
      students: number;
      bills: number;
      paid: number;
      arrears: number;
      collectionRate: number;
    };
    academicYearLabel: string;
    sditAvailable: boolean;
  } | null>(null);
  const [isLoadingFoundation, setIsLoadingFoundation] = useState(false);
  const [foundationError, setFoundationError] = useState<string | null>(null);

  const loadFoundationData = async (yearName?: string) => {
    setIsLoadingFoundation(true);
    setFoundationError(null);
    try {
      const res = await getFoundationConsolidatedSummary(yearName ?? selectedAcademicYear?.name);
      setFoundationData(res);
    } catch (e: any) {
      console.error('Error loading foundation summary:', e);
      const msg = e?.message || 'Gagal memuat konsolidasi yayasan';
      setFoundationError(msg);
      showToast('Gagal memuat konsolidasi yayasan: ' + msg, 'error');
    } finally {
      setIsLoadingFoundation(false);
    }
  };
  const [isLoading, setIsLoading] = useState(true);

  // Monthly income report
  const [monthlyData, setMonthlyData] = useState<{
    month: string;
    targetAmount: number;
    receivedAmount: number;
    remainingAmount: number;
    percentage: number;
  }[]>([]);

  // Category income report
  const [categoryData, setCategoryData] = useState<{
    categoryName: string;
    totalBills: number;
    totalReceived: number;
    remaining: number;
    percentage: number;
  }[]>([]);

  // Unit breakdown report
  const [unitData, setUnitData] = useState<{
    unit: string;
    studentCount: number;
    totalBills: number;
    totalReceived: number;
    totalArrears: number;
  }[]>([]);

  const loadReports = async () => {
    if (!selectedAcademicYearId) return;
    setIsLoading(true);

    try {
      let bills: any[] = [];
      let enrollments: any[] = [];

      if (!isSupabaseConfigured) {
        const storeBills = localStore.getBills().filter((b) => b.academic_year_id === selectedAcademicYearId);
        const storeCats = localStore.getCategories();
        const storePmts = localStore.getPayments();
        const storeAllocs = localStore.getAllocations();

        bills = storeBills.map((b) => ({
          ...b,
          category: storeCats.find((c) => c.id === b.category_id),
          allocations: storeAllocs.filter((a) => a.bill_id === b.id).map((a) => ({
            ...a,
            payment: storePmts.find((p) => p.id === a.payment_id),
          })),
        }));

        enrollments = localStore.getEnrollments().filter((e) => e.academic_year_id === selectedAcademicYearId);
      } else {
        let allBillsData: any[] = [];
        let page = 0;
        const pageSize = 1000;
        let hasMore = true;

        while (hasMore) {
          const from = page * pageSize;
          const to = from + pageSize - 1;

          const { data: bBatch, error: bErr } = await supabase
            .from('bills')
            .select(`
              id,
              student_id,
              category_id,
              billing_period,
              amount,
              status,
              category:billing_categories(name),
              allocations:payment_allocations(
                allocated_amount,
                payment:payments(status, payment_date)
              )
            `)
            .eq('academic_year_id', selectedAcademicYearId)
            .range(from, to);

          if (bErr) throw bErr;

          if (bBatch && bBatch.length > 0) {
            allBillsData = allBillsData.concat(bBatch);
            if (bBatch.length < pageSize) {
              hasMore = false;
            } else {
              page++;
            }
          } else {
            hasMore = false;
          }
        }

        bills = allBillsData;

        let allEnrData: any[] = [];
        let enrPage = 0;
        const enrPageSize = 1000;
        let enrHasMore = true;

        while (enrHasMore) {
          const { data: enrData } = await supabase
            .from('student_enrollments')
            .select('student_id, unit, grade')
            .eq('academic_year_id', selectedAcademicYearId)
            .range(enrPage * enrPageSize, (enrPage + 1) * enrPageSize - 1);

          if (enrData && enrData.length > 0) {
            allEnrData = allEnrData.concat(enrData);
            if (enrData.length < enrPageSize) enrHasMore = false;
            else enrPage++;
          } else {
            enrHasMore = false;
          }
        }

        enrollments = allEnrData;
      }

      const studentUnitMap = new Map<string, string>();
      (enrollments || []).forEach((e) => studentUnitMap.set(e.student_id, e.unit));

      // Process Monthly SPP
      const mStats: Record<string, { target: number; received: number }> = {};
      SPP_MONTHS.forEach((m) => {
        mStats[m] = { target: 0, received: 0 };
      });

      // Process Categories
      const cStats: Record<string, { bills: number; received: number }> = {};

      // Process Units
      const uStats: Record<string, { count: Set<string>; bills: number; received: number }> = {
        'SMP IT': { count: new Set(), bills: 0, received: 0 },
        'SMA IT': { count: new Set(), bills: 0, received: 0 },
      };

      for (const bill of bills || []) {
        const bAmt = Number(bill.amount || 0);
        const validPaid = (bill.allocations || [])
          .filter((a: any) => a.payment?.status === 'valid')
          .reduce((sum: number, a: any) => sum + Number(a.allocated_amount || 0), 0);

        const catObj: any = Array.isArray(bill.category) ? bill.category[0] : bill.category;
        const catName = catObj?.name || 'Lainnya';
        const unit = studentUnitMap.get(bill.student_id) || 'SMP IT';

        // Monthly
        if (bill.billing_period && mStats[bill.billing_period]) {
          if (bill.status !== 'Bebas') {
            mStats[bill.billing_period].target += bAmt;
          }
          mStats[bill.billing_period].received += validPaid;
        }

        // Category
        if (!cStats[catName]) cStats[catName] = { bills: 0, received: 0 };
        if (bill.status !== 'Bebas') cStats[catName].bills += bAmt;
        cStats[catName].received += validPaid;

        // Unit
        if (!uStats[unit]) uStats[unit] = { count: new Set(), bills: 0, received: 0 };
        uStats[unit].count.add(bill.student_id);
        if (bill.status !== 'Bebas') uStats[unit].bills += bAmt;
        uStats[unit].received += validPaid;
      }

      // Build Monthly Array
      const builtMonthly = SPP_MONTHS.map((m) => {
        const item = mStats[m];
        const rem = Math.max(0, item.target - item.received);
        const pct = item.target > 0 ? (item.received / item.target) * 100 : 0;
        return {
          month: m,
          targetAmount: item.target,
          receivedAmount: item.received,
          remainingAmount: rem,
          percentage: pct,
        };
      });
      setMonthlyData(builtMonthly);

      // Build Category Array
      const builtCategories = Object.keys(cStats).map((cName) => {
        const item = cStats[cName];
        const rem = Math.max(0, item.bills - item.received);
        const pct = item.bills > 0 ? (item.received / item.bills) * 100 : 0;
        return {
          categoryName: cName,
          totalBills: item.bills,
          totalReceived: item.received,
          remaining: rem,
          percentage: pct,
        };
      });
      setCategoryData(builtCategories);

      // Build Unit Array
      const builtUnits = Object.keys(uStats).map((uName) => {
        const item = uStats[uName];
        const rem = Math.max(0, item.bills - item.received);
        return {
          unit: uName,
          studentCount: item.count.size,
          totalBills: item.bills,
          totalReceived: item.received,
          totalArrears: rem,
        };
      });
      setUnitData(builtUnits);
    } catch (err: any) {
      console.error(err);
      showToast('Gagal memuat laporan: ' + err.message, 'error');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadReports();
  }, [selectedAcademicYearId, refreshKey]);

  useEffect(() => {
    if (activeReportTab === 'foundation') {
      loadFoundationData(selectedAcademicYear?.name);
    }
  }, [activeReportTab, selectedAcademicYear?.name, refreshKey]);

  const handleExportCurrentTab = () => {
    let filename = `Laporan_Keuangan_${selectedAcademicYear?.name.replace('/', '-')}`;
    let rows: any[] = [];

    if (activeReportTab === 'monthly') {
      filename += '_Bulanan_SPP';
      rows = monthlyData.map((m, idx) => ({
        'NO': idx + 1,
        'BULAN': m.month,
        'TARGET TAGIHAN (Rp)': m.targetAmount,
        'DITERIMA (Rp)': m.receivedAmount,
        'TERTUNGGAK (Rp)': m.remainingAmount,
        'PERSENTASE (%)': m.percentage.toFixed(2) + '%',
      }));
    } else if (activeReportTab === 'categories') {
      filename += '_Per_Kategori';
      rows = categoryData.map((c, idx) => ({
        'NO': idx + 1,
        'KATEGORI PEMBIAYAAN': c.categoryName,
        'TOTAL TAGIHAN (Rp)': c.totalBills,
        'TOTAL PEMBAYARAN (Rp)': c.totalReceived,
        'SISA TUNGGAKAN (Rp)': c.remaining,
        'PERSENTASE (%)': c.percentage.toFixed(2) + '%',
      }));
    } else if (activeReportTab === 'foundation') {
      filename += '_Konsolidasi_Yayasan_4_Unit';
      rows = (foundationData?.units || []).map((u, idx) => ({
        'NO': idx + 1,
        'UNIT': u.unit,
        'JUMLAH SISWA': u.totalStudents,
        'TOTAL TAGIHAN (Rp)': u.totalBills,
        'TOTAL PEMASUKAN (Rp)': u.totalPaid,
        'TOTAL TUNGGAKAN (Rp)': u.totalArrears,
        'KOLEKTIBILITAS (%)': u.collectionRate.toFixed(2) + '%',
      }));
      if (foundationData?.grandTotal) {
        rows.push({
          'NO': '',
          'UNIT': 'GRAND TOTAL YAYASAN',
          'JUMLAH SISWA': foundationData.grandTotal.students,
          'TOTAL TAGIHAN (Rp)': foundationData.grandTotal.bills,
          'TOTAL PEMASUKAN (Rp)': foundationData.grandTotal.paid,
          'TOTAL TUNGGAKAN (Rp)': foundationData.grandTotal.arrears,
          'KOLEKTIBILITAS (%)': foundationData.grandTotal.collectionRate.toFixed(2) + '%',
        });
      }
    } else {
      filename += '_Per_Jenjang';
      rows = unitData.map((u, idx) => ({
        'NO': idx + 1,
        'JENJANG': u.unit,
        'JUMLAH SISWA': u.studentCount,
        'TOTAL TAGIHAN (Rp)': u.totalBills,
        'TOTAL PEMASUKAN (Rp)': u.totalReceived,
        'TOTAL TUNGGAKAN (Rp)': u.totalArrears,
      }));
    }

    const worksheet = XLSX.utils.json_to_sheet(rows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Laporan');
    XLSX.writeFile(workbook, `${filename}.xlsx`);
    showToast('Laporan berhasil diexport ke Excel', 'success');
  };

  return (
    <div className="space-y-3 pb-8">
      {/* Dense Desktop-Style Toolbar */}
      <div className="bg-white rounded-xl p-3 border border-slate-200 shadow-2xs flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-slate-800 leading-tight">Laporan Keuangan & Rekapitulasi</h3>
          <p className="text-[11px] text-slate-500">
            Laporan penerimaan SPP, kategori tagihan, dan komparasi unit (T.A. {selectedAcademicYear?.name || 'Aktif'})
          </p>
        </div>

        <button
          onClick={handleExportCurrentTab}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-800 hover:bg-emerald-700 text-white text-[11px] font-bold transition shadow-2xs"
        >
          <Download className="w-3.5 h-3.5 text-gold-400" />
          <span>Export Excel</span>
        </button>
      </div>

      {/* Horizontally scrollable tabs */}
      <div className="flex border-b border-slate-200 gap-1 overflow-x-auto no-scrollbar whitespace-nowrap bg-white p-1 rounded-xl shadow-2xs">
        <button
          onClick={() => setActiveReportTab('monthly')}
          className={`py-2 px-3 font-bold text-xs rounded-lg transition shrink-0 ${
            activeReportTab === 'monthly'
              ? 'bg-emerald-800 text-white shadow-2xs'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          Pemasukan SPP Per Bulan
        </button>
        <button
          onClick={() => setActiveReportTab('categories')}
          className={`py-2 px-3 font-bold text-xs rounded-lg transition shrink-0 ${
            activeReportTab === 'categories'
              ? 'bg-emerald-800 text-white shadow-2xs'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          Per Kategori Pembiayaan
        </button>
        <button
          onClick={() => setActiveReportTab('units')}
          className={`py-2 px-3 font-bold text-xs rounded-lg transition shrink-0 ${
            activeReportTab === 'units'
              ? 'bg-emerald-800 text-white shadow-2xs'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          Rekapitulasi Unit SMP IT &amp; SMA IT
        </button>
        <button
          onClick={() => {
            setActiveReportTab('foundation');
          }}
          className={`py-2 px-3 font-bold text-xs rounded-lg transition shrink-0 flex items-center gap-1.5 ${
            activeReportTab === 'foundation'
              ? 'bg-amber-700 text-white shadow-2xs'
              : 'text-amber-800 bg-amber-50/80 hover:bg-amber-100 border border-amber-300'
          }`}
        >
          <Building2 className="w-3.5 h-3.5" />
          <span>🏛️ Konsolidasi Yayasan (TK, SD, SMP, SMA)</span>
        </button>
      </div>

      {activeReportTab === 'monthly' && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
          <div className="overflow-x-auto max-h-[calc(100vh-230px)] overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 z-20 bg-slate-100 shadow-2xs">
                <tr className="text-slate-600 font-bold uppercase tracking-wider text-[10px] border-b border-slate-200">
                  <th className="py-2.5 px-3 w-10 text-center sticky left-0 bg-slate-100 z-20">No</th>
                  <th className="py-2.5 px-3 sticky left-10 bg-slate-100 z-20 min-w-[120px]">Bulan</th>
                  <th className="py-2.5 px-3 text-right min-w-[110px]">Target SPP</th>
                  <th className="py-2.5 px-3 text-right min-w-[110px]">Diterima</th>
                  <th className="py-2.5 px-3 text-right min-w-[110px]">Tertunggak</th>
                  <th className="py-2.5 px-3 text-center min-w-[90px]">Realisasi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-medium">
                {monthlyData.map((m, idx) => (
                  <tr key={m.month} className="hover:bg-slate-50/60 group">
                    <td className="py-2 px-3 text-center text-slate-400 font-bold sticky left-0 bg-white group-hover:bg-slate-50 z-10">{idx + 1}</td>
                    <td className="py-2 px-3 font-bold text-slate-800 sticky left-10 bg-white group-hover:bg-slate-50 z-10 whitespace-nowrap">{m.month}</td>
                    <td className="py-2 px-3 text-right text-slate-700 whitespace-nowrap">
                      Rp{m.targetAmount.toLocaleString('id-ID')}
                    </td>
                    <td className="py-2 px-3 text-right font-bold text-emerald-700 whitespace-nowrap">
                      Rp{m.receivedAmount.toLocaleString('id-ID')}
                    </td>
                    <td className="py-2 px-3 text-right font-bold text-rose-600 whitespace-nowrap">
                      Rp{m.remainingAmount.toLocaleString('id-ID')}
                    </td>
                    <td className="py-2 px-3 text-center whitespace-nowrap">
                      <span
                        className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-black ${
                          m.percentage >= 80
                            ? 'bg-emerald-100 text-emerald-800'
                            : m.percentage >= 40
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-rose-100 text-rose-800'
                        }`}
                      >
                        {m.percentage.toFixed(1)}%
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="sticky bottom-0 z-20 bg-slate-100 border-t-2 border-slate-300">
                <tr className="font-black text-slate-900 text-xs">
                  <td className="py-2.5 px-3 text-center sticky left-0 bg-slate-100 z-20" colSpan={2}>
                    TOTAL SPP (JULI - JUNI)
                  </td>
                  <td className="py-2.5 px-3 text-right whitespace-nowrap">
                    Rp{monthlyData.reduce((s, m) => s + m.targetAmount, 0).toLocaleString('id-ID')}
                  </td>
                  <td className="py-2.5 px-3 text-right text-emerald-800 whitespace-nowrap">
                    Rp{monthlyData.reduce((s, m) => s + m.receivedAmount, 0).toLocaleString('id-ID')}
                  </td>
                  <td className="py-2.5 px-3 text-right text-rose-700 whitespace-nowrap">
                    Rp{monthlyData.reduce((s, m) => s + m.remainingAmount, 0).toLocaleString('id-ID')}
                  </td>
                  <td className="py-2.5 px-3 text-center whitespace-nowrap">
                    {(
                      (monthlyData.reduce((s, m) => s + m.receivedAmount, 0) /
                        (monthlyData.reduce((s, m) => s + m.targetAmount, 0) || 1)) *
                      100
                    ).toFixed(1)}
                    %
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {activeReportTab === 'categories' && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
          <div className="overflow-x-auto max-h-[calc(100vh-230px)] overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 z-20 bg-slate-100 shadow-2xs">
                <tr className="text-slate-600 font-bold uppercase tracking-wider text-[10px] border-b border-slate-200">
                  <th className="py-2.5 px-3 w-10 text-center sticky left-0 bg-slate-100 z-20">No</th>
                  <th className="py-2.5 px-3 sticky left-10 bg-slate-100 z-20 min-w-[150px]">Kategori Tagihan</th>
                  <th className="py-2.5 px-3 text-right min-w-[110px]">Total Tagihan</th>
                  <th className="py-2.5 px-3 text-right min-w-[110px]">Diterima</th>
                  <th className="py-2.5 px-3 text-right min-w-[110px]">Sisa Tagihan</th>
                  <th className="py-2.5 px-3 text-center min-w-[90px]">Persentase</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-medium">
                {categoryData.map((c, idx) => (
                  <tr key={c.categoryName} className="hover:bg-slate-50/60 group">
                    <td className="py-2 px-3 text-center text-slate-400 font-bold sticky left-0 bg-white group-hover:bg-slate-50 z-10">{idx + 1}</td>
                    <td className="py-2 px-3 font-bold text-slate-800 sticky left-10 bg-white group-hover:bg-slate-50 z-10 whitespace-nowrap">{c.categoryName}</td>
                    <td className="py-2 px-3 text-right text-slate-700 whitespace-nowrap">
                      Rp{c.totalBills.toLocaleString('id-ID')}
                    </td>
                    <td className="py-2 px-3 text-right font-bold text-emerald-700 whitespace-nowrap">
                      Rp{c.totalReceived.toLocaleString('id-ID')}
                    </td>
                    <td className="py-2 px-3 text-right font-bold text-rose-600 whitespace-nowrap">
                      Rp{c.remaining.toLocaleString('id-ID')}
                    </td>
                    <td className="py-2 px-3 text-center whitespace-nowrap">
                      <span className="font-bold text-slate-700">{c.percentage.toFixed(1)}%</span>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="sticky bottom-0 z-20 bg-slate-100 border-t-2 border-slate-300">
                <tr className="font-black text-slate-900 text-xs">
                  <td className="py-2.5 px-3 text-center sticky left-0 bg-slate-100 z-20" colSpan={2}>
                    TOTAL SELURUH KATEGORI
                  </td>
                  <td className="py-2.5 px-3 text-right whitespace-nowrap">
                    Rp{categoryData.reduce((s, c) => s + c.totalBills, 0).toLocaleString('id-ID')}
                  </td>
                  <td className="py-2.5 px-3 text-right text-emerald-800 whitespace-nowrap">
                    Rp{categoryData.reduce((s, c) => s + c.totalReceived, 0).toLocaleString('id-ID')}
                  </td>
                  <td className="py-2.5 px-3 text-right text-rose-700 whitespace-nowrap">
                    Rp{categoryData.reduce((s, c) => s + c.remaining, 0).toLocaleString('id-ID')}
                  </td>
                  <td className="py-2.5 px-3 text-center whitespace-nowrap">-</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {activeReportTab === 'units' && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
          <div className="overflow-x-auto max-h-[calc(100vh-230px)] overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 z-20 bg-slate-100 shadow-2xs">
                <tr className="text-slate-600 font-bold uppercase tracking-wider text-[10px] border-b border-slate-200">
                  <th className="py-2.5 px-3 w-10 text-center sticky left-0 bg-slate-100 z-20">No</th>
                  <th className="py-2.5 px-3 sticky left-10 bg-slate-100 z-20 min-w-[120px]">Jenjang Unit</th>
                  <th className="py-2.5 px-3 text-center min-w-[100px]">Jumlah Siswa</th>
                  <th className="py-2.5 px-3 text-right min-w-[110px]">Total Tagihan</th>
                  <th className="py-2.5 px-3 text-right min-w-[110px]">Total Pemasukan</th>
                  <th className="py-2.5 px-3 text-right min-w-[110px]">Total Tunggakan</th>
                </tr>
              </thead>
            <tbody className="divide-y divide-slate-100 font-medium">
              {unitData.map((u, idx) => (
                <tr key={u.unit} className="hover:bg-slate-50/60 group">
                  <td className="py-2 px-3 text-center text-slate-400 font-bold sticky left-0 bg-white group-hover:bg-slate-50 z-10">{idx + 1}</td>
                  <td className="py-2 px-3 font-bold text-slate-800 sticky left-10 bg-white group-hover:bg-slate-50 z-10 whitespace-nowrap">{u.unit}</td>
                  <td className="py-2 px-3 text-center font-bold text-slate-700 whitespace-nowrap">{u.studentCount} siswa</td>
                  <td className="py-2 px-3 text-right text-slate-700 whitespace-nowrap">
                    Rp{u.totalBills.toLocaleString('id-ID')}
                  </td>
                  <td className="py-2 px-3 text-right font-bold text-emerald-700 whitespace-nowrap">
                    Rp{u.totalReceived.toLocaleString('id-ID')}
                  </td>
                  <td className="py-2 px-3 text-right font-bold text-rose-600 whitespace-nowrap">
                    Rp{u.totalArrears.toLocaleString('id-ID')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      )}

      {activeReportTab === 'foundation' && (
        <div className="space-y-3">
          {/* Sub-header & Refresh */}
          <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-amber-700 text-white flex items-center justify-center shrink-0">
                <Building2 className="w-4 h-4" />
              </div>
              <div>
                <h4 className="text-xs font-bold text-amber-950">
                  Konsolidasi Keuangan Lintas Unit Yayasan Al-Qur'aniyyah
                </h4>
                <p className="text-[11px] text-amber-800">
                  Gabungan real-time dari Database TK/SD IT &amp; SMP/SMA IT (T.A. {foundationData?.academicYearLabel || selectedAcademicYear?.name || 'Aktif'})
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <a
                href={SDIT_PORTAL_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="px-2.5 py-1.5 rounded-lg bg-white border border-amber-300 text-amber-900 hover:bg-amber-100 text-[11px] font-bold transition"
              >
                Buka Portal TK &amp; SD IT ↗
              </a>
              <button
                onClick={() => loadFoundationData(selectedAcademicYear?.name)}
                disabled={isLoadingFoundation}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-700 hover:bg-amber-800 disabled:opacity-60 text-white text-[11px] font-bold transition shadow-2xs"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingFoundation ? 'animate-spin' : ''}`} />
                <span>{isLoadingFoundation ? 'Memuat...' : 'Muat Ulang'}</span>
              </button>
            </div>
          </div>

          {foundationError && (
            <div className="bg-rose-50 border border-rose-200 text-rose-800 rounded-xl p-3 text-xs flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>Gagal memuat data lintas unit: {foundationError}</span>
              </div>
              <button
                onClick={() => loadFoundationData(selectedAcademicYear?.name)}
                className="px-2.5 py-1 bg-rose-700 text-white rounded-lg text-[11px] font-bold hover:bg-rose-800"
              >
                Coba Lagi
              </button>
            </div>
          )}

          {isLoadingFoundation && !foundationData ? (
            <div className="bg-white rounded-xl border border-slate-200 p-10 text-center space-y-2">
              <RefreshCw className="w-6 h-6 text-amber-700 animate-spin mx-auto" />
              <p className="text-xs font-semibold text-slate-600">
                Mengambil data gabungan dari database TK/SD IT &amp; SMP/SMA IT...
              </p>
            </div>
          ) : foundationData ? (
            <>
              {/* Grand Total Summary Cards */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                <div className="bg-white rounded-xl p-3 border border-slate-200 shadow-2xs">
                  <div className="flex items-center justify-between text-slate-500 text-[11px] font-semibold">
                    <span>Total Siswa (4 Unit)</span>
                    <Users className="w-4 h-4 text-amber-700" />
                  </div>
                  <p className="text-lg font-black text-slate-900 mt-1">
                    {foundationData.grandTotal.students.toLocaleString('id-ID')} <span className="text-xs font-semibold text-slate-500">siswa</span>
                  </p>
                </div>

                <div className="bg-white rounded-xl p-3 border border-slate-200 shadow-2xs">
                  <div className="flex items-center justify-between text-slate-500 text-[11px] font-semibold">
                    <span>Total Tagihan Yayasan</span>
                    <Receipt className="w-4 h-4 text-slate-600" />
                  </div>
                  <p className="text-lg font-black text-slate-900 mt-1">
                    Rp{foundationData.grandTotal.bills.toLocaleString('id-ID')}
                  </p>
                </div>

                <div className="bg-white rounded-xl p-3 border border-emerald-200 shadow-2xs">
                  <div className="flex items-center justify-between text-emerald-700 text-[11px] font-semibold">
                    <span>Total Pemasukan Yayasan</span>
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  </div>
                  <p className="text-lg font-black text-emerald-700 mt-1">
                    Rp{foundationData.grandTotal.paid.toLocaleString('id-ID')}
                  </p>
                  <p className="text-[10px] font-bold text-emerald-600 mt-0.5">
                    Kolektibilitas: {foundationData.grandTotal.collectionRate.toFixed(1)}%
                  </p>
                </div>

                <div className="bg-white rounded-xl p-3 border border-rose-200 shadow-2xs">
                  <div className="flex items-center justify-between text-rose-700 text-[11px] font-semibold">
                    <span>Total Tunggakan Yayasan</span>
                    <AlertCircle className="w-4 h-4 text-rose-600" />
                  </div>
                  <p className="text-lg font-black text-rose-600 mt-1">
                    Rp{foundationData.grandTotal.arrears.toLocaleString('id-ID')}
                  </p>
                </div>
              </div>

              {/* 4-Unit Breakdown Table */}
              <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-100 border-b border-slate-200">
                      <tr className="text-slate-600 font-bold uppercase tracking-wider text-[10px]">
                        <th className="py-2.5 px-3 w-10 text-center">No</th>
                        <th className="py-2.5 px-3 min-w-[140px]">Jenjang Unit</th>
                        <th className="py-2.5 px-3 text-center min-w-[90px]">Sumber DB</th>
                        <th className="py-2.5 px-3 text-center min-w-[90px]">Jumlah Siswa</th>
                        <th className="py-2.5 px-3 text-right min-w-[120px]">Total Tagihan</th>
                        <th className="py-2.5 px-3 text-right min-w-[120px]">Total Pemasukan</th>
                        <th className="py-2.5 px-3 text-right min-w-[120px]">Total Tunggakan</th>
                        <th className="py-2.5 px-3 text-center min-w-[100px]">Kolektibilitas</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-medium">
                      {foundationData.units.map((u, idx) => {
                        const isTkSd = u.unit === 'TK IT' || u.unit === 'SD IT';
                        return (
                          <tr key={u.unit} className="hover:bg-slate-50/60">
                            <td className="py-2.5 px-3 text-center text-slate-400 font-bold">{idx + 1}</td>
                            <td className="py-2.5 px-3 font-bold text-slate-800 whitespace-nowrap">{u.unit}</td>
                            <td className="py-2.5 px-3 text-center whitespace-nowrap">
                              <span
                                className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                  isTkSd
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-emerald-100 text-emerald-800'
                                }`}
                              >
                                {isTkSd ? 'Portal TK/SD' : 'Portal SMP/SMA'}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-center font-bold text-slate-700 whitespace-nowrap">
                              {u.totalStudents.toLocaleString('id-ID')} siswa
                            </td>
                            <td className="py-2.5 px-3 text-right text-slate-700 whitespace-nowrap">
                              Rp{u.totalBills.toLocaleString('id-ID')}
                            </td>
                            <td className="py-2.5 px-3 text-right font-bold text-emerald-700 whitespace-nowrap">
                              Rp{u.totalPaid.toLocaleString('id-ID')}
                            </td>
                            <td className="py-2.5 px-3 text-right font-bold text-rose-600 whitespace-nowrap">
                              Rp{u.totalArrears.toLocaleString('id-ID')}
                            </td>
                            <td className="py-2.5 px-3 text-center whitespace-nowrap">
                              <span
                                className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-black ${
                                  u.collectionRate >= 80
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : u.collectionRate >= 40
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-rose-100 text-rose-800'
                                }`}
                              >
                                {u.collectionRate.toFixed(1)}%
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot className="bg-slate-100 border-t-2 border-slate-300">
                      <tr className="font-black text-slate-900 text-xs">
                        <td className="py-2.5 px-3 text-center" colSpan={3}>
                          GRAND TOTAL YAYASAN (4 UNIT)
                        </td>
                        <td className="py-2.5 px-3 text-center whitespace-nowrap">
                          {foundationData.grandTotal.students.toLocaleString('id-ID')} siswa
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          Rp{foundationData.grandTotal.bills.toLocaleString('id-ID')}
                        </td>
                        <td className="py-2.5 px-3 text-right text-emerald-800 whitespace-nowrap">
                          Rp{foundationData.grandTotal.paid.toLocaleString('id-ID')}
                        </td>
                        <td className="py-2.5 px-3 text-right text-rose-700 whitespace-nowrap">
                          Rp{foundationData.grandTotal.arrears.toLocaleString('id-ID')}
                        </td>
                        <td className="py-2.5 px-3 text-center whitespace-nowrap">
                          {foundationData.grandTotal.collectionRate.toFixed(1)}%
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            </>
          ) : null}
        </div>
      )}
    </div>
  );
};
