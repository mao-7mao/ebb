import { ProcurementItem, ProcurementCategory, ProcurementStatus, PurchaseProgressStatus, PurchaserType } from "../types/procurement";
import { normalizeProcurementDate, compareDatesDesc } from "../utils/dateUtils";

/**
 * 試算表狀態字串映射為 ProcurementStatus
 */
export function mapStatusFromSheet(statusStr: string): ProcurementStatus {
  if (!statusStr) return "pending_assistant";
  const s = String(statusStr).toLowerCase();
  if (s.includes("pending_professor") || s.includes("待教授")) return "pending_professor";
  if (s.includes("partially_approved") || s.includes("部分通過")) return "partially_approved";
  if (s.includes("approved") || s.includes("已核准") || s.includes("通過")) return "approved";
  if (s.includes("rejected") || s.includes("退回") || s.includes("不予通過")) return "rejected";
  if (s.includes("purchased") || s.includes("已採購") || s.includes("入庫")) return "purchased";
  return "pending_assistant";
}

/**
 * 採購進程字串映射為 PurchaseProgressStatus
 */
export function mapProgressFromSheet(progStr: string): PurchaseProgressStatus {
  if (!progStr) return "pending_purchase";
  const s = String(progStr).toLowerCase();
  if (s.includes("completed") || s.includes("入庫") || s.includes("完成")) return "completed";
  if (s.includes("arrived") || s.includes("到貨") || s.includes("delivered")) return "delivered";
  if (s.includes("student_purchased") || s.includes("請購人已買") || s.includes("學生已買")) return "student_purchased";
  if (s.includes("professor_purchased") || s.includes("教授已買")) return "professor_purchased";
  if (s.includes("postpayment") || s.includes("貨到")) return "postpayment";
  return "pending_purchase";
}

/**
 * 解析品項文字（如 "1. NaOH (1 瓶)\n2. HCl (2 瓶)" 或 "NaOH (1 瓶)"）
 */
export function parseItemSummaryText(
  summary: string, 
  category: ProcurementCategory, 
  totalPrice: number, 
  purpose: string, 
  vendor: string
) {
  if (!summary || !summary.trim()) {
    return [{
      id: "line_1",
      category,
      itemName: "請購品項",
      quantity: 1,
      unit: "件",
      estimatedUnitPrice: totalPrice,
      estimatedTotalPrice: totalPrice,
      purpose,
      vendorName: vendor,
      status: "pending_assistant" as ProcurementStatus
    }];
  }

  const lines = summary.split("\n").map(l => l.trim()).filter(Boolean);
  const result: any[] = [];

  lines.forEach((line, idx) => {
    let cleanLine = line.replace(/^\d+[\.\、\)]\s*/, "");
    let qty = 1;
    let unit = "件";
    const match = cleanLine.match(/\(([^)]+)\)$/);
    if (match) {
      const inner = match[1].trim();
      cleanLine = cleanLine.replace(/\(([^)]+)\)$/, "").trim();
      const qtyMatch = inner.match(/^(\d+(?:\.\d+)?)\s*(.*)$/);
      if (qtyMatch) {
        qty = parseFloat(qtyMatch[1]) || 1;
        unit = qtyMatch[2] || "件";
      } else {
        unit = inner;
      }
    }

    const unitPrice = lines.length === 1 ? Math.round(totalPrice / (qty || 1)) : 0;
    const lineTotal = lines.length === 1 ? totalPrice : 0;

    result.push({
      id: `line_${idx + 1}`,
      category,
      itemName: cleanLine || "品項",
      quantity: qty,
      unit,
      estimatedUnitPrice: unitPrice,
      estimatedTotalPrice: lineTotal,
      purpose,
      vendorName: vendor,
      status: "pending_assistant" as ProcurementStatus
    });
  });

  if (result.length === 0) {
    result.push({
      id: "line_1",
      category,
      itemName: summary,
      quantity: 1,
      unit: "件",
      estimatedUnitPrice: totalPrice,
      estimatedTotalPrice: totalPrice,
      purpose,
      vendorName: vendor,
      status: "pending_assistant" as ProcurementStatus
    });
  }

  return result;
}

/**
 * 健壯的 CSV 行解析器（支援引號與多行內容）
 */
export function parseCSVToRows(text: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const nextChar = text[i + 1];

    if (inQuotes) {
      if (char === '"' && nextChar === '"') {
        currentCell += '"';
        i++; // skip escaped quote
      } else if (char === '"') {
        inQuotes = false;
      } else {
        currentCell += char;
      }
    } else {
      if (char === '"') {
        inQuotes = true;
      } else if (char === ',') {
        currentRow.push(currentCell.trim());
        currentCell = "";
      } else if (char === '\r') {
        // ignore CR
      } else if (char === '\n') {
        currentRow.push(currentCell.trim());
        if (currentRow.some(c => c.length > 0)) {
          rows.push(currentRow);
        }
        currentRow = [];
        currentCell = "";
      } else {
        currentCell += char;
      }
    }
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell.trim());
    if (currentRow.some(c => c.length > 0)) {
      rows.push(currentRow);
    }
  }

  return rows;
}

/**
 * 從 Google Apps Script Webhook (doGet) 讀取請購清單
 */
export async function fetchItemsFromGasWebhook(url: string): Promise<{
  success: boolean;
  items?: ProcurementItem[];
  needsCodeUpdate?: boolean;
  message?: string;
}> {
  if (!url || !url.trim()) {
    return { success: false, message: "未設定 Google Apps Script Webhook 網址" };
  }

  try {
    const cleanUrl = url.trim();
    const cacheBustedUrl = `${cleanUrl}${cleanUrl.includes("?") ? "&" : "?"}_t=${Date.now()}`;
    const res = await fetch(cacheBustedUrl, {
      method: "GET",
      cache: "no-store"
    });

    if (!res.ok) {
      return { success: false, message: `伺服器回應錯誤 (${res.status} ${res.statusText})` };
    }

    const data = await res.json();

    // 判斷是否為舊版 Code.gs 回傳的預設 status: ok 訊息 (沒有 items)
    if (data && data.status === "ok" && !Array.isArray(data.items)) {
      return {
        success: false,
        needsCodeUpdate: true,
        message: "已連線至 Google Apps Script，但您目前部署的 Code.gs 尚未支援 doGet 資料讀取。請至 Apps Script 更新腳本。"
      };
    }

    if (data && Array.isArray(data.items)) {
      const normalizedItems: ProcurementItem[] = data.items.map((it: any) => ({
        ...it,
        createdAt: normalizeProcurementDate(it.createdAt, it.requisitionNo || it.id)
      }));
      normalizedItems.sort((a, b) => compareDatesDesc(a.createdAt, b.createdAt, a.requisitionNo, b.requisitionNo));
      return {
        success: true,
        items: normalizedItems,
        message: `成功從 Google Apps Script 同步 ${normalizedItems.length} 筆請購資料！`
      };
    }

    return { success: false, message: "回傳格式不符合預期 (缺少 items 清單)" };
  } catch (err: any) {
    console.warn("fetchItemsFromGasWebhook error", err);
    return { success: false, message: `無法讀取 Webhook: ${err.message || err}` };
  }
}

/**
 * 從 Google Sheet CSV Export 網址讀取請購清單
 */
export async function fetchItemsFromGoogleSheetCsv(sheetUrl: string): Promise<{
  success: boolean;
  items?: ProcurementItem[];
  message?: string;
}> {
  if (!sheetUrl || !sheetUrl.trim()) {
    return { success: false, message: "未設定 Google Sheet 試算表網址" };
  }

  try {
    let csvUrl = sheetUrl.trim();
    // 檢查是否為一般的 Google Sheets 網址，並轉為 CSV export 網址
    const match = csvUrl.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    if (match && match[1]) {
      const spreadsheetId = match[1];
      const gidMatch = csvUrl.match(/gid=([0-9]+)/);
      const gid = gidMatch ? gidMatch[1] : "0";
      csvUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/gviz/tq?tqx=out:csv&gid=${gid}`;
    }

    const res = await fetch(csvUrl);
    if (!res.ok) {
      return { success: false, message: `無法從 Google 試算表下載 CSV (HTTP ${res.status})，請確認該試算表已開啟「知道連結的任何人都可以檢視」。` };
    }

    const csvText = await res.text();
    const rows = parseCSVToRows(csvText);

    if (rows.length <= 1) {
      return { success: true, items: [], message: "試算表為空或僅有標題列。" };
    }

    const normalizeHeader = (h: string) =>
      String(h || "")
        .trim()
        .replace(/（/g, "(")
        .replace(/）/g, ")")
        .replace(/\s+/g, "")
        .toLowerCase();

    const headers = (rows[0] || []).map(h => (h || "").trim());
    const normHeaders = headers.map(normalizeHeader);
    const findHeaderIdx = (aliases: string[], fallback: number) => {
      for (const alias of aliases) {
        const t = normalizeHeader(alias);
        const exact = normHeaders.indexOf(t);
        if (exact !== -1) return exact;
      }
      for (const alias of aliases) {
        const t = normalizeHeader(alias);
        if (t.length < 2) continue;
        const partial = normHeaders.findIndex(h => h.includes(t));
        if (partial !== -1) return partial;
      }
      return fallback;
    };

    const hasBudgetCol = findHeaderIdx(["經費計畫", "計畫名稱", "經費來源", "計畫"], -1) !== -1;
    const reqNoCol = findHeaderIdx(["請購單號", "單號"], 0);
    const createdAtCol = findHeaderIdx(["申請時間", "申請日期", "時間戳記", "日期"], 1);
    const applicantNameCol = findHeaderIdx(["申請人", "請購人", "姓名"], 2);
    const applicantEmailCol = findHeaderIdx(["聯絡信箱", "申請人信箱", "Email", "電子郵件"], 3);
    const categoryCol = findHeaderIdx(["類別", "分類"], 4);
    const itemSummaryCol = findHeaderIdx(["品項清單與規格", "品項清單", "品項名稱", "品項"], 5);
    const totalPriceCol = findHeaderIdx(["預估總額(NT$)", "預估總額", "總額", "預估金額"], 6);
    const purposeCol = findHeaderIdx(["請購目的", "請購用途", "用途"], hasBudgetCol ? 8 : 7);
    const vendorCol = findHeaderIdx(["建議廠商/平台", "廠商/平台", "建議廠商", "廠商"], hasBudgetCol ? 9 : 8);
    const statusCol = findHeaderIdx(["審核狀態", "狀態"], hasBudgetCol ? 10 : 9);
    const progressCol = findHeaderIdx(["採購進程", "購買進程", "進程"], hasBudgetCol ? 11 : 10);
    const jsonCol = findHeaderIdx(["資料細節(JSON)", "資料細節", "JSON"], hasBudgetCol ? 13 : 12);

    const looksLikeJson = (val?: string) => {
      if (!val) return false;
      const s = val.trim();
      return s.startsWith("{") && s.endsWith("}");
    };

    const isModeLabel = (val?: string) =>
      Boolean(val && (val.includes("達3,000元") || val.includes("未滿3,000元") || val.includes("免比價")));

    const isExplicitStatus = (val?: string) => {
      if (!val || looksLikeJson(val) || isModeLabel(val)) return false;
      const low = val.toLowerCase();
      return (
        low.includes("pending_assistant") ||
        low.includes("pending_professor") ||
        low.includes("partially_approved") ||
        low.includes("approved") ||
        low.includes("rejected") ||
        low.includes("purchased") ||
        low.includes("待admin") ||
        low.includes("待教授") ||
        low.includes("部分通過") ||
        low.includes("已核准") ||
        low.includes("已退回") ||
        low.includes("教授退回") ||
        low.includes("已採購")
      );
    };

    const isExplicitProgress = (val?: string) => {
      if (!val || looksLikeJson(val) || isModeLabel(val)) return false;
      const low = val.toLowerCase();
      return (
        low.includes("completed") ||
        low.includes("delivered") ||
        low.includes("arrived") ||
        low.includes("student_purchased") ||
        low.includes("professor_purchased") ||
        low.includes("postpayment") ||
        low.includes("pending_purchase") ||
        low.includes("入庫") ||
        low.includes("完成") ||
        low.includes("到貨") ||
        low.includes("已買") ||
        low.includes("貨到") ||
        low.includes("待採購")
      );
    };

    const scoreRichness = (obj: any): number => {
      if (!obj || typeof obj !== "object") return -999;
      let score = 0;
      if (obj.id && !String(obj.id).startsWith("req_sheet_") && !String(obj.id).startsWith("req_csv_")) score += 15;
      if (isExplicitStatus(obj.vendorName)) score -= 30;
      if (obj.chemicalDetails?.casNumber || obj.chemicalDetails?.chemicalEnglishName) score += 15;
      if (Array.isArray(obj.items)) {
        obj.items.forEach((sub: any) => {
          if (sub?.chemicalDetails?.casNumber || sub?.chemicalDetails?.chemicalEnglishName || sub?.chemicalDetails?.purity) score += 12;
          if ((Number(sub?.estimatedUnitPrice) || 0) > 0 || (Number(sub?.estimatedTotalPrice) || 0) > 0) score += 8;
          if (isExplicitStatus(sub?.vendorName)) score -= 10;
        });
      }
      return score;
    };

    const items: ProcurementItem[] = [];

    // 從第二列開始
    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      if (!row || row.length === 0) continue;
      if (!row[reqNoCol] && !row[applicantNameCol] && !row[itemSummaryCol]) continue;

      // 掃描整列尋找最完整的 JSON（相容欄位左移錯位的歷史列）
      const jsonCandidates: { col: number; score: number; obj: any }[] = [];
      for (let c = 0; c < row.length; c++) {
        if (!looksLikeJson(row[c])) continue;
        try {
          const parsed = JSON.parse(row[c]);
          if (parsed && (parsed.requisitionNo || parsed.id || Array.isArray(parsed.items))) {
            jsonCandidates.push({ col: c, score: scoreRichness(parsed), obj: parsed });
          }
        } catch (e) {}
      }

      if (jsonCandidates.length > 0) {
        let richest = jsonCandidates[0];
        let targetEntry = jsonCandidates.find(c => c.col === jsonCol);
        jsonCandidates.forEach(c => {
          if (c.score > richest.score) richest = c;
        });

        const parsed: any = { ...richest.obj };
        if (targetEntry && targetEntry !== richest) {
          if (targetEntry.obj.status && targetEntry.obj.status !== "pending_assistant") parsed.status = targetEntry.obj.status;
          if (targetEntry.obj.purchaseProgress) parsed.purchaseProgress = targetEntry.obj.purchaseProgress;
          if (targetEntry.obj.purchaser && targetEntry.obj.purchaser !== "unassigned") parsed.purchaser = targetEntry.obj.purchaser;
          if (targetEntry.obj.assistantReview) parsed.assistantReview = targetEntry.obj.assistantReview;
          if (targetEntry.obj.professorReview) parsed.professorReview = targetEntry.obj.professorReview;
          if (targetEntry.obj.actualPurchaseInfo) parsed.actualPurchaseInfo = targetEntry.obj.actualPurchaseInfo;
        }

        const shifted = isExplicitStatus(row[vendorCol]) || isModeLabel(row[progressCol]);
        if (isExplicitStatus(row[statusCol]) && (!shifted || !row[statusCol].includes("待審核"))) {
          parsed.status = mapStatusFromSheet(row[statusCol]);
        }
        if (isExplicitProgress(row[progressCol])) {
          parsed.purchaseProgress = mapProgressFromSheet(row[progressCol]);
        }
        items.push(parsed);
        continue;
      }

      const reqNo = row[reqNoCol] || `EBB-${i}`;
      const createdAt = normalizeProcurementDate(row[createdAtCol], reqNo);
      const applicantName = row[applicantNameCol] || "未具名";
      const applicantEmail = row[applicantEmailCol] || "";
      const rawCategory = (row[categoryCol] || "consumable").toLowerCase();
      const category: ProcurementCategory = rawCategory === "chemical" ? "chemical" : rawCategory === "equipment" ? "equipment" : "consumable";
      const itemSummary = row[itemSummaryCol] || "";
      const estimatedTotalPrice = parseFloat((row[totalPriceCol] || "0").replace(/[^0-9.]/g, "")) || 0;
      const purpose = row[purposeCol] || "";
      const vendorName = row[vendorCol] || "";
      const status = mapStatusFromSheet(row[statusCol] || "pending_assistant");
      const purchaseProgress = mapProgressFromSheet(row[progressCol] || "pending_purchase");

      const parsedLines = parseItemSummaryText(itemSummary, category, estimatedTotalPrice, purpose, vendorName);

      items.push({
        id: `req_csv_${reqNo.replace(/[^a-zA-Z0-9_-]/g, "")}_${i}`,
        requisitionNo: reqNo,
        createdAt,
        applicantName,
        applicantEmail,
        department: "EBB Lab",
        category,
        itemName: parsedLines[0]?.itemName || itemSummary || "請購品項",
        quantity: parsedLines[0]?.quantity || 1,
        unit: parsedLines[0]?.unit || "件",
        estimatedUnitPrice: parsedLines[0]?.estimatedUnitPrice || estimatedTotalPrice,
        estimatedTotalPrice,
        purpose,
        vendorName,
        status,
        purchaseProgress,
        purchaser: (row[progressCol] && row[progressCol].includes("postpayment") ? "postpayment" : "unassigned") as PurchaserType,
        items: parsedLines
      });
    }

    items.sort((a, b) => compareDatesDesc(a.createdAt, b.createdAt, a.requisitionNo, b.requisitionNo));

    return {
      success: true,
      items,
      message: `成功從 Google 試算表 CSV 解析出 ${items.length} 筆請購資料！`
    };
  } catch (err: any) {
    console.warn("fetchItemsFromGoogleSheetCsv error", err);
    return { success: false, message: `讀取試算表 CSV 失敗: ${err.message || err}` };
  }
}

/**
 * 發送刪除請購單請求至 Google Apps Script Webhook (雙向同步刪除)
 */
export async function deleteRequisitionInGasWebhook(
  url: string,
  requisitionNo: string,
  id: string
): Promise<{ success: boolean; message?: string }> {
  if (!url || !url.trim()) return { success: false, message: "未設定 Webhook 網址" };

  try {
    const cleanUrl = url.trim();
    const res = await fetch(cleanUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        action: "delete_request",
        requisitionNo,
        id
      })
    });

    if (!res.ok) {
      return { success: false, message: `伺服器回應錯誤 (${res.status})` };
    }

    const data = await res.json().catch(() => null);
    return {
      success: true,
      message: data?.message || `已通知 Google 試算表刪除請購單 ${requisitionNo}`
    };
  } catch (err: any) {
    console.warn("deleteRequisitionInGasWebhook error", err);
    return { success: false, message: err.message || String(err) };
  }
}

/**
 * 合併雲端最新項目與本地暫存項目
 * 實現雙向權威同步：
 * - 當遠端試算表 (remoteItems) 成功取得資料時，遠端為單一真實來源 (Single Source of Truth)
 * - 若 Google Sheet 後端已刪除某筆請購單，該單據將自本地緩存與狀態中徹底移除，絕不重新復原舊資料
 * - 僅保留「剛在本機送出且尚未同步至試算表之最新未提交本地草稿」
 */
export function mergeProcurementItems(
  localItems: ProcurementItem[],
  remoteItems: ProcurementItem[]
): ProcurementItem[] {
  // 若遠端成功載入資料（非空陣列），遠端為權威基準
  if (remoteItems && remoteItems.length > 0) {
    const remoteReqNos = new Set<string>();
    const remoteIds = new Set<string>();

    const normalizedRemote = remoteItems.map(item => {
      const norm = {
        ...item,
        createdAt: normalizeProcurementDate(item.createdAt, item.requisitionNo || item.id)
      };
      if (item.requisitionNo) remoteReqNos.add(item.requisitionNo.trim());
      if (item.id) remoteIds.add(item.id.trim());
      return norm;
    });

    // 檢查本地是否含有「剛在前端建立、尚未發送到試算表之全新本地臨時草稿」
    const now = Date.now();
    const pendingLocalDrafts = (localItems || []).filter(local => {
      if (!local) return false;
      // 來自試算表載入的項目 (req_sheet_*) 若不在遠端清單中，代表已在 Google Sheet 被刪除，必須剔除
      if (local.id && local.id.startsWith("req_sheet_")) return false;
      // 若其單號或 ID 曾與遠端相同，但已被遠端剔除，代表為歷史已刪除資料，絕不保留
      if (local.requisitionNo && remoteReqNos.has(local.requisitionNo.trim())) return false;
      if (local.id && remoteIds.has(local.id.trim())) return false;

      // 檢查是否為剛在本瀏覽器送出的純本機項目 (id 格式通常為 req_數字時間戳)
      const timestampMatch = local.id && local.id.match(/^req_(\d{12,14})$/);
      if (timestampMatch) {
        const createdTs = parseInt(timestampMatch[1], 10);
        // 若在 15 分鐘內建立的純本地草稿且尚未上傳，暫時保留
        if (!isNaN(createdTs) && now - createdTs < 15 * 60 * 1000) {
          return true;
        }
      }
      return false;
    });

    const merged = [...pendingLocalDrafts, ...normalizedRemote];
    merged.sort((a, b) => compareDatesDesc(a.createdAt, b.createdAt, a.requisitionNo, b.requisitionNo));
    return merged;
  }

  // 若遠端無資料（離線狀態或未配置），回傳已標準化之本地資料
  const fallback = (localItems || []).map(item => ({
    ...item,
    createdAt: normalizeProcurementDate(item.createdAt, item.requisitionNo || item.id)
  }));
  fallback.sort((a, b) => compareDatesDesc(a.createdAt, b.createdAt, a.requisitionNo, b.requisitionNo));
  return fallback;
}
