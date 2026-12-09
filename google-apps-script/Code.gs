/**
 * EBB Lab 實驗室請購系統 - Google Apps Script 後端串接腳本 (Code.gs)
 *
 * 【教授簽核方式：直接回信，信件內不含任何連結】
 * 教授收到簽核信後，直接按「回覆」，在最上方第一行寫以下任一種：
 *   核准                  （預設：請購人自購）
 *   核准 貨到後付款
 *   核准 教授統購
 *   退回：原因
 * 系統每 5 分鐘自動掃描 Admin 信箱中教授的回信，處理後通知請購人並抄送 Admin。
 *
 * 設定步驟：
 * 1. 新建 Google Sheets 試算表（例如命名為「EBB Lab 請購與採購紀錄表」）。
 * 2. 「擴充功能」->「Apps Script」，將本檔案全部內容覆蓋貼入 Code.gs。
 * 3. 修改下方 CONFIG 中的信箱與工作表名稱。
 * 4. 「部署」->「新增部署作業」->「網頁應用程式」：
 *    - 執行身分：我（必須是 ADMIN_EMAIL 這個 Gmail 帳號，因為要讀取它的收件匣）
 *    - 誰可以存取：任何人 (Anyone)
 * 5. 在編輯器選擇函式 setupReplyTrigger（或 initSheets）並按「執行」一次：
 *    自動建立「請購總表」與「已核准採購進程」工作表、建立每 5 分鐘排程並完成授權。
 *    （部署後只要打開網頁應用程式網址、前端同步或測試連線，也會自動建立這兩張工作表）
 * 6. 之後每次修改程式，都要「部署」->「管理部署作業」->編輯->「新版本」。
 * 7. 複製「網頁應用程式網址」貼回前端請購系統的 Webhook 設定欄位。
 */

const CONFIG = {
  SHEET_NAME_REQUESTS: "請購總表",
  SHEET_NAME_PURCHASED: "已核准採購進程",
  ADMIN_EMAIL: "ebblab115@gmail.com", // 系統管理員 / admin
  PROFESSOR_EMAIL: "klchang@mail.nsysu.edu.tw", // 教授
  LAB_NAME: "EBB Lab",
  WEB_APP_URL: "https://ai.studio/build" // 線上請購系統網址（前端，信件內不使用）
};

const CHEMICAL_REQUEST_HEADERS = [
  "藥品英文名", "CAS Number", "純度", "包裝規格", "藥品廠牌", "GHS危害/MSDS"
];

const DEFAULT_REQUEST_HEADERS = [
  "請購單號", "申請時間", "申請人", "聯絡信箱", "類別",
  "品項清單與規格", "預估總額 (NT$)", "請購目的",
  "建議廠商/平台", "審核狀態", "採購進程", "採購規範說明",
  "藥品英文名", "CAS Number", "純度", "包裝規格", "藥品廠牌", "GHS危害/MSDS",
  "資料細節(JSON)"
];

const CHEMICAL_PURCHASED_HEADERS = [
  "藥品英文名", "CAS Number", "純度", "包裝規格", "藥品廠牌"
];

const DEFAULT_PURCHASED_HEADERS = [
  "請購單號", "核准日期", "品項名稱", "數量/單位",
  "指定採購人", "購買進程", "實際金額 (NT$)", "備註",
  "藥品英文名", "CAS Number", "純度", "包裝規格", "藥品廠牌"
];

/**
 * 處理 POST 請求
 */
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return responseJSON({ success: false, error: "No post data received" });
    }

    const data = JSON.parse(e.postData.contents);
    const action = data.action;
    const item = data.item;

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    initSheets(ss);

    // 1. 測試連線 (Ping)
    if (action === "ping") {
      return responseJSON({
        success: true,
        message: "EBB Lab Apps Script Webhook is active and connected!",
        timestamp: new Date().toISOString()
      });
    }

    // 2. 新請購單提交（依實際表頭動態對齊欄位，自動相容含/不含「經費計畫」等不同表頭版本）
    if (action === "create_request") {
      const sheet = getRequestSheet_(ss) || getOrCreateSheet(ss, CONFIG.SHEET_NAME_REQUESTS, DEFAULT_REQUEST_HEADERS);
      const headers = ensureRequestSheetHeaders_(sheet);
      const cols = getRequestSheetCols_(headers);
      const itemSummary = buildItemSummary_(item);
      const isOver3000 = (Number(item.estimatedTotalPrice) || 0) >= 3000;
      const modeLabel = isOver3000
        ? "達3,000元(需附多家比價，Admin初審後送教授終審)"
        : "未滿3,000元小額(免比價，Admin初審後送教授終審)";

      const rowValues = buildRequestRowByHeaders_(
        headers,
        item,
        itemSummary,
        modeLabel,
        "待Admin初審 (pending_assistant)",
        "待審核 (未購買)"
      );
      sheet.appendRow(rowValues);

      // 防止 Google Sheets 將 CAS Number (如 64-17-5) 自動誤判成日期
      if (cols.casNumber >= 0 && rowValues[cols.casNumber]) {
        sheet.getRange(sheet.getLastRow(), cols.casNumber + 1).setNumberFormat("@").setValue(rowValues[cols.casNumber]);
      }

      // 請購人提交一律發 Mail 通知 Admin 初審
      sendMailToAdminOnSubmit(item, itemSummary, isOver3000);

      return responseJSON({ success: true, message: "Request logged to Google Sheets and Admin notified." });
    }

    // 2.1 Admin 退回請購單 (直接通知請購人，不通知教授)
    if (action === "admin_rejected" || action === "assistant_rejected") {
      updateSheetRowStatus(ss, CONFIG.SHEET_NAME_REQUESTS, item.requisitionNo, "已退回 (rejected)", "退回修正", item);
      sendRejectionEmailToApplicant(item, item.assistantReview?.comment || "請補充詳細規格後重新送出。");
      return responseJSON({ success: true, message: "Admin rejected request and notified applicant directly." });
    }

    // 2.2 Admin 初審通過 -> 轉呈教授終審 (寄出簽核信，教授直接回信)
    if (action === "admin_approved_forward_professor" || action === "assistant_approved_forward_professor") {
      updateSheetRowStatus(ss, CONFIG.SHEET_NAME_REQUESTS, item.requisitionNo, "待教授終審 (pending_professor)", "待審核 (未購買)", item);
      sendMailToProfessorOnForward(item);
      return responseJSON({ success: true, message: "Admin approved and forwarded requisition to professor." });
    }

    // 3. 教授終審 (由前端網頁操作時使用；教授回信審核則由 checkProfessorReplies 處理)
    if (action === "approve_request" || action === "professor_approved") {
      updateSheetRowStatus(ss, CONFIG.SHEET_NAME_REQUESTS, item.requisitionNo, "已核准待採購", purchaserToProgress_(item.purchaser), item);

      // 同步寫入「已核准採購進程」分頁
      logApprovedItemToProgressSheet(ss, item);

      // 教授核准回覆：同時發送給請購人並抄送admin (CC)
      sendApprovalEmailToApplicantAndAdmin(item);

      return responseJSON({ success: true, message: "Professor approved; applicant and admin notified." });
    }

    if (action === "professor_rejected") {
      updateSheetRowStatus(ss, CONFIG.SHEET_NAME_REQUESTS, item.requisitionNo, "教授退回 (rejected)", "退回暫不採購", item);
      sendProfessorRejectionEmail(item);
      return responseJSON({ success: true, message: "Professor rejected; applicant and admin notified." });
    }

    // 3.5 審批資料或品項內容直接更新（同步更新所有對應試算表欄位 + JSON）
    if (action === "update_request" && item && item.requisitionNo) {
      updateSheetRowStatus(
        ss,
        CONFIG.SHEET_NAME_REQUESTS,
        item.requisitionNo,
        statusToLabel_(item.status),
        progressToLabel_(item.purchaseProgress),
        item,
        true
      );
      return responseJSON({ success: true, message: `Requisition ${item.requisitionNo} updated.` });
    }

    // 4. 更新購買進程 (包含：請購人已購買、教授已購買、已到貨、完成結案)
    if (action === "update_purchase_progress") {
      const progressStatus = data.progressStatus || item.purchaseProgress || "已購買";
      const progressLabel = progressToLabel_(progressStatus);
      const purchaser = data.purchaser || item.purchaser || "";
      const invoiceNo = data.invoiceNo || (item.actualPurchaseInfo ? item.actualPurchaseInfo.invoiceNumber : "") || "";
      const rawNote = data.note || (item.actualPurchaseInfo ? item.actualPurchaseInfo.note : "") || "";
      const note = invoiceNo && rawNote.indexOf(invoiceNo) === -1
        ? (rawNote ? `${rawNote} (單據:${invoiceNo})` : `單據:${invoiceNo}`)
        : rawNote;
      const actualTotal = item.actualPurchaseInfo && item.actualPurchaseInfo.actualTotalPrice != null
        ? item.actualPurchaseInfo.actualTotalPrice
        : undefined;

      // 更新進程表與主表
      updateProgressSheet(ss, item.requisitionNo, progressLabel, purchaser, note, actualTotal, invoiceNo);
      if (item && item.requisitionNo) {
        updateSheetRowStatus(ss, CONFIG.SHEET_NAME_REQUESTS, item.requisitionNo, statusToLabel_(item.status), progressLabel, item);
      }

      return responseJSON({ success: true, message: `Purchase progress updated to ${progressLabel}` });
    }

    // 4.5 標記採購完成 (前端 handleMarkPurchased 觸發)
    if (action === "mark_purchased" && item && item.requisitionNo) {
      const purchaseInfo = item.actualPurchaseInfo || {};
      const purchaser = purchaseInfo.purchasedBy || item.purchaser || "";
      const invoiceNo = purchaseInfo.invoiceNumber || "";
      const rawNote = purchaseInfo.note || "";
      const note = invoiceNo && rawNote.indexOf(invoiceNo) === -1
        ? (rawNote ? `${rawNote} (單據:${invoiceNo})` : `單據:${invoiceNo}`)
        : rawNote;

      updateProgressSheet(ss, item.requisitionNo, "採購完成 (completed)", purchaser, note, purchaseInfo.actualTotalPrice, invoiceNo);
      updateSheetRowStatus(ss, CONFIG.SHEET_NAME_REQUESTS, item.requisitionNo, "已採購 (purchased)", "採購完成 (completed)", item);

      return responseJSON({ success: true, message: `Requisition ${item.requisitionNo} marked as purchased.` });
    }

    // 5. 雙向同步刪除請購單 (前端 deleteRequisitionInGasWebhook 觸發)
    if (action === "delete_request") {
      const targetReqNo = (item && item.requisitionNo) || data.requisitionNo;
      if (!targetReqNo) {
        return responseJSON({ success: false, error: "Missing requisitionNo for delete_request" });
      }
      deleteSheetRowsByRequisitionNo_(ss, CONFIG.SHEET_NAME_REQUESTS, targetReqNo);
      deleteSheetRowsByRequisitionNo_(ss, CONFIG.SHEET_NAME_PURCHASED, targetReqNo);
      return responseJSON({ success: true, message: `Requisition ${targetReqNo} deleted from Google Sheets.` });
    }

    return responseJSON({ success: false, error: `Unknown action: ${action}` });

  } catch (err) {
    return responseJSON({ success: false, error: err.toString() });
  }
}

/**
 * 處理 GET 請求 - 供網頁前端讀取試算表中的請購清單 (JSON)
 */
function doGet(e) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    initSheets(ss);
    const sheet = getRequestSheet_(ss);

    if (!sheet) {
      return responseJSON({ success: true, count: 0, items: [] });
    }

    const data = sheet.getDataRange().getValues();
    if (!data || data.length <= 1) {
      return responseJSON({ success: true, count: 0, items: [] });
    }

    const headers = data[0].map(function(h) { return String(h || "").trim(); });
    const cols = getRequestSheetCols_(headers);

    const items = [];
    for (let i = 1; i < data.length; i++) {
      const row = data[i];
      const reqNoVal = cellStr_(row, cols.reqNo);
      const applicantVal = cellStr_(row, cols.applicantName);
      const summaryVal = cellStr_(row, cols.itemSummary);
      if (!reqNoVal && !applicantVal && !summaryVal) continue; // 跳過空白列

      // 1. 優先解析「資料細節(JSON)」欄位（並備援掃描同列中因舊版欄位錯位而落在鄰欄的 JSON）
      const parsed = extractJsonItemFromRow_(row, cols.json);
      if (parsed && (parsed.requisitionNo || parsed.id)) {
        const sheetStatusRaw = cellStr_(row, cols.status);
        const sheetProgressRaw = cellStr_(row, cols.progress);
        if (sheetStatusRaw && !looksLikeJson_(sheetStatusRaw)) {
          parsed.status = mapStatus(sheetStatusRaw);
        }
        if (sheetProgressRaw && !looksLikeJson_(sheetProgressRaw)) {
          parsed.purchaseProgress = mapProgress(sheetProgressRaw);
        }
        items.push(parsed);
        continue;
      }

      // 2. 還原自欄位 (相容舊版歷史試算表紀錄)
      const rebuilt = rebuildItemFromRow_(row, cols, i);
      items.push(rebuilt);
    }

    // 依申請時間由新到舊排序
    items.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));

    return responseJSON({
      success: true,
      timestamp: new Date().toISOString(),
      count: items.length,
      items: items
    });
  } catch (err) {
    return responseJSON({
      success: false,
      error: err.toString()
    });
  }
}

// ======================================================================
// 教授「直接回信」簽核：自動讀取回信並處理（信件內不含任何連結）
// ======================================================================

// 首次使用請在編輯器手動執行一次：建立工作表、建立每 5 分鐘一次的排程，並完成 Gmail 授權
function setupReplyTrigger() {
  initSheets();
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === "checkProfessorReplies") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("checkProfessorReplies").timeBased().everyMinutes(5).create();
}

// HTML escape
function esc_(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, function(c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}

function getLabel_(name) {
  return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name);
}

// 排程主程式：掃描教授回信 -> 判讀 -> 處理
function checkProfessorReplies() {
  const LABEL_DONE = "EBB-reply-done";
  const LABEL_MANUAL = "EBB-reply-manual";
  const labelDone = getLabel_(LABEL_DONE);
  const labelManual = getLabel_(LABEL_MANUAL);

  const query = "from:" + CONFIG.PROFESSOR_EMAIL + " newer_than:30d -label:" + LABEL_DONE + " -label:" + LABEL_MANUAL;
  const threads = GmailApp.search(query, 0, 30);

  threads.forEach(function(thread) {
    try {
      const m = thread.getFirstMessageSubject().match(/單號\s*([A-Za-z0-9_\-]+)/);
      if (!m) return; // 不是請購簽核信
      const reqNo = m[1];

      const msgs = thread.getMessages();
      for (let k = 0; k < msgs.length; k++) {
        const msg = msgs[k];
        if (msg.getFrom().toLowerCase().indexOf(CONFIG.PROFESSOR_EMAIL.toLowerCase()) === -1) continue;

        const found = findRequest_(reqNo);
        if (!found) { thread.addLabel(labelManual); return; }

        // 已處理過（例如教授已從前端網頁審批）
        if (mapStatus(found.status) !== "pending_professor") { thread.addLabel(labelDone); return; }

        const result = parseProfessorReply_(msg.getPlainBody());
        if (!result) {
          thread.addLabel(labelManual);
          notifyAdminUnparsed_(reqNo, msg);
          return;
        }

        applyProfessorDecision_(found, result.decision, result.purchaser, result.comment);
        thread.addLabel(labelDone);
        return;
      }
    } catch (err) {
      Logger.log("checkProfessorReplies error: " + err);
    }
  });
}

// 判讀回信內容：只看最上方（去掉引用的原信）
function parseProfessorReply_(rawBody) {
  let text = String(rawBody || "").replace(/\r/g, "");

  // 去掉引用的原信：遇到下列任一標記就截斷
  const cutPatterns = [
    /張教授您好/,
    /國立中山大學 EBB Lab 請購審核簽呈/,
    /^>.*/m,
    /^\s*On .+wrote:/m,
    /.*寫道[:：]/,
    /^-{2,}\s*(Original|原始)/mi,
    /^\s*(寄件者|From|發件人)\s*[:：]/m,
    /^_{5,}/m
  ];
  let cut = text.length;
  cutPatterns.forEach(function(p) {
    const idx = text.search(p);
    if (idx !== -1 && idx < cut) cut = idx;
  });
  text = text.substring(0, cut).trim();
  if (!text) return null;

  const head = text.substring(0, 400);

  // 先判斷退回（避免「不通過」被當成「通過」）
  if (/退回|不予通過|不通過|不同意|不核准|不准|不可以|不行|reject|deny/i.test(head)) {
    const reason = head.replace(/^(不予通過|退回|不通過|不同意|不核准)[\s:：，,、\-]*/, "").trim();
    return { decision: "reject", purchaser: "", comment: reason || "教授退回，請洽 Admin 或教授確認。" };
  }

  if (/核准|同意|通過|准予|可以|好的|approve|\bok\b/i.test(head)) {
    let purchaser = "student";
    if (/貨到|後付款|廠商請款|postpayment/i.test(head)) purchaser = "postpayment";
    else if (/統購|教授購|教授自購/.test(head)) purchaser = "professor";
    const comment = head
      .replace(/^(核准|同意|通過|准予採購|准予|可以|好的|approve|ok)[\s:：，,、\-]*/i, "")
      .replace(/^(貨到後付款|貨到後付款 \(廠商請款\)|教授統購|請購人自購)[\s:：，,、\-]*/, "")
      .trim();
    return { decision: "approve", purchaser: purchaser, comment: comment };
  }

  return null; // 看不懂 -> 交給人工
}

// 回信無法判讀 -> 通知 Admin 人工處理
function notifyAdminUnparsed_(reqNo, msg) {
  try {
    const excerpt = String(msg.getPlainBody() || "").substring(0, 300);
    MailApp.sendEmail({
      to: CONFIG.ADMIN_EMAIL,
      subject: "[" + CONFIG.LAB_NAME + "] 教授回信無法自動判讀，請人工處理：單號 " + reqNo,
      body: "教授針對單號 " + reqNo + " 的回信內容無法自動判讀為核准或退回。\n" +
            "請至請購系統手動審批，或再向教授確認。\n\n回信開頭內容：\n" + excerpt
    });
  } catch (err) {
    Logger.log("notifyAdminUnparsed_ failed: " + err);
  }
}

// 套用教授決定：更新試算表並寄通知
function applyProfessorDecision_(found, decision, purchaser, comment) {
  const item = found.item;
  const reqNo = item.requisitionNo;
  const approved = decision === "approve";
  item.professorReview = {
    reviewerName: "Prof. K.L. Chang",
    reviewedAt: Utilities.formatDate(new Date(), "Asia/Taipei", "yyyy-MM-dd"),
    approved: approved,
    decision: decision,
    comment: comment || (approved ? "准予採購" : "規格不符或暫不採購。"),
    designatedPurchaser: approved ? purchaser : "unassigned"
  };

  if (approved) {
    item.purchaser = purchaser;
    item.status = "approved";
    item.purchaseProgress = purchaser === "postpayment" ? "postpayment" : "pending_purchase";
    updateSheetRowStatus(found.ss, CONFIG.SHEET_NAME_REQUESTS, reqNo, "已核准待採購", purchaserToProgress_(purchaser), item);
    logApprovedItemToProgressSheet(found.ss, item);
    sendApprovalEmailToApplicantAndAdmin(item);
  } else {
    item.purchaser = "unassigned";
    item.status = "rejected";
    updateSheetRowStatus(found.ss, CONFIG.SHEET_NAME_REQUESTS, reqNo, "教授退回 (rejected)", "退回暫不採購", item);
    sendProfessorRejectionEmail(item);
  }
}

// 依表頭找出請購單；JSON 欄位讀不到時，改由各欄位還原
function findRequest_(reqNo) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = getRequestSheet_(ss);
  if (!sheet) return null;
  const data = sheet.getDataRange().getValues();
  if (!data || data.length <= 1) return null;

  const headers = data[0].map(function(h) { return String(h || "").trim(); });
  const cols = getRequestSheetCols_(headers);

  for (let i = 1; i < data.length; i++) {
    if (cellStr_(data[i], cols.reqNo) !== String(reqNo).trim()) continue;

    let item = extractJsonItemFromRow_(data[i], cols.json);
    if (!item || !item.applicantName) {
      item = rebuildItemFromRow_(data[i], cols, i);
    }
    if (!item.requisitionNo) item.requisitionNo = String(reqNo).trim();
    return { item: item, status: cellStr_(data[i], cols.status), ss: ss };
  }
  return null;
}

// ======================================================================
// 表頭動態對齊與欄位還原工具（徹底避免試算表增刪或調整欄位順序造成錯位）
// ======================================================================

function normalizeHeader_(h) {
  return String(h || "")
    .trim()
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/\s+/g, "")
    .toLowerCase();
}

function findHeaderIndex_(headers, aliases, fallback) {
  const normalized = headers.map(normalizeHeader_);
  // 1. 精準比對（忽略空白與全半形括號）
  for (let a = 0; a < aliases.length; a++) {
    const target = normalizeHeader_(aliases[a]);
    const idx = normalized.indexOf(target);
    if (idx !== -1) return idx;
  }
  // 2. 包含關鍵字比對
  for (let a = 0; a < aliases.length; a++) {
    const target = normalizeHeader_(aliases[a]);
    if (target.length < 2) continue;
    for (let i = 0; i < normalized.length; i++) {
      if (normalized[i] && normalized[i].indexOf(target) !== -1) return i;
    }
  }
  return fallback;
}

function getRequestSheetCols_(headers) {
  const budgetCol = findHeaderIndex_(headers, ["經費計畫", "計畫名稱", "經費來源", "計畫"], -1);
  const hasLegacyBudget = budgetCol !== -1;

  return {
    reqNo: findHeaderIndex_(headers, ["請購單號", "單號"], 0),
    createdAt: findHeaderIndex_(headers, ["申請時間", "申請日期", "時間戳記", "日期"], 1),
    applicantName: findHeaderIndex_(headers, ["申請人", "請購人", "姓名"], 2),
    applicantEmail: findHeaderIndex_(headers, ["聯絡信箱", "申請人信箱", "Email", "電子郵件"], 3),
    category: findHeaderIndex_(headers, ["類別", "分類"], 4),
    itemSummary: findHeaderIndex_(headers, ["品項清單與規格", "品項清單", "品項名稱", "品項"], 5),
    totalPrice: findHeaderIndex_(headers, ["預估總額(NT$)", "預估總額", "總額", "預估金額"], 6),
    budgetProject: budgetCol,
    purpose: findHeaderIndex_(headers, ["請購目的", "請購用途", "用途"], hasLegacyBudget ? 8 : 7),
    vendor: findHeaderIndex_(headers, ["建議廠商/平台", "廠商/平台", "建議廠商", "廠商"], hasLegacyBudget ? 9 : 8),
    status: findHeaderIndex_(headers, ["審核狀態", "狀態"], hasLegacyBudget ? 10 : 9),
    progress: findHeaderIndex_(headers, ["採購進程", "購買進程", "進程"], hasLegacyBudget ? 11 : 10),
    modeLabel: findHeaderIndex_(headers, ["採購規範說明", "採購規範", "規範說明"], hasLegacyBudget ? 12 : 11),
    chemEnglishName: findHeaderIndex_(headers, ["藥品英文名", "英文化學品名", "英文品名", "英文名"], -1),
    casNumber: findHeaderIndex_(headers, ["CAS Number", "CAS號碼", "CAS號", "CAS"], -1),
    purity: findHeaderIndex_(headers, ["純度", "純度等級", "純度規格"], -1),
    packageSize: findHeaderIndex_(headers, ["包裝規格", "包裝容量", "藥品規格"], -1),
    brand: findHeaderIndex_(headers, ["藥品廠牌", "原廠廠牌", "廠牌", "品牌"], -1),
    ghsMsds: findHeaderIndex_(headers, ["GHS危害/MSDS", "GHS危害", "危害分類", "MSDS"], -1),
    json: findHeaderIndex_(headers, ["資料細節(JSON)", "資料細節", "JSON"], hasLegacyBudget ? 13 : 12)
  };
}

function getPurchasedSheetCols_(headers) {
  return {
    reqNo: findHeaderIndex_(headers, ["請購單號", "單號"], 0),
    approvedDate: findHeaderIndex_(headers, ["核准日期", "日期"], 1),
    itemName: findHeaderIndex_(headers, ["品項名稱", "品項"], 2),
    qtyUnit: findHeaderIndex_(headers, ["數量/單位", "數量"], 3),
    purchaser: findHeaderIndex_(headers, ["指定採購人", "採購人"], 4),
    progress: findHeaderIndex_(headers, ["購買進程", "採購進程", "進程"], 5),
    actualPrice: findHeaderIndex_(headers, ["實際金額(NT$)", "實際金額", "金額"], 6),
    note: findHeaderIndex_(headers, ["備註", "說明"], 7),
    chemEnglishName: findHeaderIndex_(headers, ["藥品英文名", "英文化學品名", "英文品名", "英文名"], -1),
    casNumber: findHeaderIndex_(headers, ["CAS Number", "CAS號碼", "CAS號", "CAS"], -1),
    purity: findHeaderIndex_(headers, ["純度", "純度等級", "純度規格"], -1),
    packageSize: findHeaderIndex_(headers, ["包裝規格", "包裝容量", "藥品規格"], -1),
    brand: findHeaderIndex_(headers, ["藥品廠牌", "原廠廠牌", "廠牌", "品牌"], -1),
    applicantName: findHeaderIndex_(headers, ["申請人", "請購人"], -1),
    vendor: findHeaderIndex_(headers, ["建議廠商/平台", "廠商/平台", "廠商"], -1),
    invoiceNo: findHeaderIndex_(headers, ["發票號碼", "單據號碼", "發票"], -1)
  };
}

// 確保主工作表具有藥品欄位與「資料細節(JSON)」表頭（舊表會自動於 JSON 欄前補齊缺少的藥品欄位，不破壞既有資料）
function ensureRequestSheetHeaders_(sheet) {
  const lastCol = sheet.getLastColumn();
  if (lastCol === 0) {
    sheet.appendRow(DEFAULT_REQUEST_HEADERS);
    sheet.getRange(1, 1, 1, DEFAULT_REQUEST_HEADERS.length).setBackground("#e8f0fe").setFontWeight("bold");
    sheet.setFrozenRows(1);
    formatCasColumnAsText_(sheet, DEFAULT_REQUEST_HEADERS);
    return DEFAULT_REQUEST_HEADERS.slice();
  }

  let headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function(h) { return String(h || "").trim(); });

  const chemChecks = [
    { label: "藥品英文名", aliases: ["藥品英文名", "英文化學品名", "英文品名", "英文名"] },
    { label: "CAS Number", aliases: ["CAS Number", "CAS號碼", "CAS號", "CAS"] },
    { label: "純度", aliases: ["純度", "純度等級", "純度規格"] },
    { label: "包裝規格", aliases: ["包裝規格", "包裝容量", "藥品規格"] },
    { label: "藥品廠牌", aliases: ["藥品廠牌", "原廠廠牌", "廠牌", "品牌"] },
    { label: "GHS危害/MSDS", aliases: ["GHS危害/MSDS", "GHS危害", "危害分類", "MSDS"] }
  ];

  const missingChem = [];
  chemChecks.forEach(function(item) {
    if (findHeaderIndex_(headers, item.aliases, -1) === -1) {
      missingChem.push(item.label);
    }
  });

  if (missingChem.length > 0) {
    const jsonIdx = findHeaderIndex_(headers, ["資料細節(JSON)", "資料細節", "JSON"], -1);
    if (jsonIdx !== -1) {
      // 插入於「資料細節(JSON)」左側，既有列的 JSON 內容會自動右移保持對齊
      const insertAtCol = jsonIdx + 1;
      sheet.insertColumnsBefore(insertAtCol, missingChem.length);
      sheet.getRange(1, insertAtCol, 1, missingChem.length)
        .setValues([missingChem])
        .setBackground("#e8f0fe")
        .setFontWeight("bold");
      headers.splice.apply(headers, [jsonIdx, 0].concat(missingChem));
    } else {
      const startCol = headers.length + 1;
      sheet.getRange(1, startCol, 1, missingChem.length)
        .setValues([missingChem])
        .setBackground("#e8f0fe")
        .setFontWeight("bold");
      headers = headers.concat(missingChem);
    }
  }

  const jsonIdxAfter = findHeaderIndex_(headers, ["資料細節(JSON)", "資料細節", "JSON"], -1);
  if (jsonIdxAfter === -1) {
    const newCol = headers.length + 1;
    sheet.getRange(1, newCol).setValue("資料細節(JSON)").setBackground("#e8f0fe").setFontWeight("bold");
    headers.push("資料細節(JSON)");
  }

  formatCasColumnAsText_(sheet, headers);
  return headers;
}

// 向下相容舊函式名稱
function ensureJsonColumnHeader_(sheet) {
  return ensureRequestSheetHeaders_(sheet);
}

// 確保「已核准採購進程」工作表也具備藥品資訊欄位
function ensurePurchasedSheetHeaders_(sheet) {
  const lastCol = sheet.getLastColumn();
  if (lastCol === 0) {
    sheet.appendRow(DEFAULT_PURCHASED_HEADERS);
    sheet.getRange(1, 1, 1, DEFAULT_PURCHASED_HEADERS.length).setBackground("#e8f0fe").setFontWeight("bold");
    sheet.setFrozenRows(1);
    formatCasColumnAsText_(sheet, DEFAULT_PURCHASED_HEADERS);
    return DEFAULT_PURCHASED_HEADERS.slice();
  }

  let headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function(h) { return String(h || "").trim(); });
  const chemChecks = [
    { label: "藥品英文名", aliases: ["藥品英文名", "英文化學品名", "英文品名", "英文名"] },
    { label: "CAS Number", aliases: ["CAS Number", "CAS號碼", "CAS號", "CAS"] },
    { label: "純度", aliases: ["純度", "純度等級", "純度規格"] },
    { label: "包裝規格", aliases: ["包裝規格", "包裝容量", "藥品規格"] },
    { label: "藥品廠牌", aliases: ["藥品廠牌", "原廠廠牌", "廠牌", "品牌"] }
  ];

  const missingChem = [];
  chemChecks.forEach(function(item) {
    if (findHeaderIndex_(headers, item.aliases, -1) === -1) {
      missingChem.push(item.label);
    }
  });

  if (missingChem.length > 0) {
    const startCol = headers.length + 1;
    sheet.getRange(1, startCol, 1, missingChem.length)
      .setValues([missingChem])
      .setBackground("#e8f0fe")
      .setFontWeight("bold");
    headers = headers.concat(missingChem);
  }

  formatCasColumnAsText_(sheet, headers);
  return headers;
}

// 將 CAS Number 欄位格式設為純文字，避免如 64-17-5 被試算表自動轉成日期
function formatCasColumnAsText_(sheet, headers) {
  const casIdx = findHeaderIndex_(headers, ["CAS Number", "CAS號碼", "CAS號", "CAS"], -1);
  if (casIdx >= 0) {
    const maxRows = Math.max(sheet.getMaxRows(), 2);
    if (maxRows > 1) {
      sheet.getRange(2, casIdx + 1, maxRows - 1, 1).setNumberFormat("@");
    }
  }
}

// 擷取請購單中的所有藥品品項詳細欄位（同時支援單品項與多品項請購單）
function getChemicalLines_(item) {
  if (!item) return [];
  const rawLines = (item.items && item.items.length > 0) ? item.items : [item];
  const chemLines = [];

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i] || {};
    const cd = line.chemicalDetails || (rawLines.length === 1 ? item.chemicalDetails : null) || {};
    const hasChemDetails = !!(
      cd.casNumber || cd.chemicalEnglishName || cd.purity ||
      cd.packageSize || cd.brand || (cd.ghsHazard && cd.ghsHazard.length) || cd.msdsUrl
    );
    const isChem = (line.category === "chemical") || (!line.category && item.category === "chemical") || hasChemDetails;
    if (!isChem) continue;

    let ghsText = "";
    if (Array.isArray(cd.ghsHazard)) {
      ghsText = cd.ghsHazard.filter(Boolean).join(", ");
    } else if (cd.ghsHazard) {
      ghsText = String(cd.ghsHazard).trim();
    }
    const msdsText = cd.msdsUrl ? String(cd.msdsUrl).trim() : "";
    const hazardMsds = [ghsText, msdsText ? ("MSDS: " + msdsText) : ""].filter(Boolean).join(" | ");

    chemLines.push({
      itemName: String(line.itemName || item.itemName || "").trim(),
      englishName: String(cd.chemicalEnglishName || "").trim(),
      casNumber: String(cd.casNumber || "").trim(),
      purity: String(cd.purity || "").trim(),
      packageSize: String(cd.packageSize || "").trim(),
      brand: String(cd.brand || "").trim(),
      ghsHazard: ghsText,
      msdsUrl: msdsText,
      hazardMsds: hazardMsds
    });
  }

  return chemLines;
}

// 將單筆或多筆藥品的指定欄位格式化為試算表儲存格文字
function formatChemicalField_(chemLines, key) {
  if (!chemLines || chemLines.length === 0) return "";
  if (chemLines.length === 1) {
    return chemLines[0][key] || "";
  }
  const hasAny = chemLines.some(function(c) { return !!c[key]; });
  if (!hasAny) return "";
  return chemLines.map(function(c, idx) {
    return `${idx + 1}. ${c[key] || "-"}`;
  }).join("\n");
}

function getChemicalSummaryFields_(item) {
  const chemLines = getChemicalLines_(item);
  return {
    englishName: formatChemicalField_(chemLines, "englishName"),
    casNumber: formatChemicalField_(chemLines, "casNumber"),
    purity: formatChemicalField_(chemLines, "purity"),
    packageSize: formatChemicalField_(chemLines, "packageSize"),
    brand: formatChemicalField_(chemLines, "brand"),
    hazardMsds: formatChemicalField_(chemLines, "hazardMsds")
  };
}

function buildItemSummary_(item) {
  if (item && item.items && item.items.length > 0) {
    return item.items.map(function(it, idx) {
      return `${idx + 1}. ${it.itemName} (${it.quantity} ${it.unit || "件"})`;
    }).join("\n");
  }
  return `${(item && item.itemName) || ""} (${(item && item.quantity) || 1} ${(item && item.unit) || "件"})`;
}

// 依據工作表實際表頭組裝一列寫入資料（支援 13 欄、14 欄含經費計畫、含藥品欄位或任何自訂順序）
function buildRequestRowByHeaders_(headers, item, itemSummary, modeLabel, statusText, progressText) {
  const cols = getRequestSheetCols_(headers);
  const maxCol = Math.max(headers.length, cols.json + 1);
  const row = new Array(maxCol).fill("");
  const chemFields = getChemicalSummaryFields_(item);

  if (cols.reqNo >= 0) row[cols.reqNo] = item.requisitionNo || "";
  if (cols.createdAt >= 0) row[cols.createdAt] = item.createdAt || Utilities.formatDate(new Date(), "Asia/Taipei", "yyyy-MM-dd HH:mm");
  if (cols.applicantName >= 0) row[cols.applicantName] = item.applicantName || "";
  if (cols.applicantEmail >= 0) row[cols.applicantEmail] = item.applicantEmail || "";
  if (cols.category >= 0) row[cols.category] = item.category || "";
  if (cols.itemSummary >= 0) row[cols.itemSummary] = itemSummary;
  if (cols.totalPrice >= 0) row[cols.totalPrice] = Number(item.estimatedTotalPrice) || 0;
  if (cols.budgetProject >= 0) row[cols.budgetProject] = item.budgetProject || "";
  if (cols.purpose >= 0) row[cols.purpose] = item.purpose || "";
  if (cols.vendor >= 0) row[cols.vendor] = item.vendorName || item.platform || "";
  if (cols.status >= 0) row[cols.status] = statusText;
  if (cols.progress >= 0) row[cols.progress] = progressText;
  if (cols.modeLabel >= 0) row[cols.modeLabel] = modeLabel;
  if (cols.chemEnglishName >= 0) row[cols.chemEnglishName] = chemFields.englishName;
  if (cols.casNumber >= 0) row[cols.casNumber] = chemFields.casNumber;
  if (cols.purity >= 0) row[cols.purity] = chemFields.purity;
  if (cols.packageSize >= 0) row[cols.packageSize] = chemFields.packageSize;
  if (cols.brand >= 0) row[cols.brand] = chemFields.brand;
  if (cols.ghsMsds >= 0) row[cols.ghsMsds] = chemFields.hazardMsds;
  if (cols.json >= 0) row[cols.json] = JSON.stringify(item);

  return row;
}

function cellStr_(row, idx) {
  if (idx == null || idx < 0 || idx >= row.length) return "";
  const val = row[idx];
  if (val == null) return "";
  return String(val).trim();
}

function formatCellDate_(val) {
  if (val instanceof Date && !isNaN(val.getTime())) {
    const hm = Utilities.formatDate(val, "Asia/Taipei", "HH:mm");
    return hm === "00:00"
      ? Utilities.formatDate(val, "Asia/Taipei", "yyyy-MM-dd")
      : Utilities.formatDate(val, "Asia/Taipei", "yyyy-MM-dd HH:mm");
  }
  return String(val || "").trim();
}

function looksLikeJson_(s) {
  return typeof s === "string" && s.trim().indexOf("{") === 0 && s.trim().lastIndexOf("}") === s.trim().length - 1;
}

// 優先讀取指定 JSON 欄；若因舊版欄位錯位落在鄰欄，自動往回掃描同列還原
function extractJsonItemFromRow_(row, jsonCol) {
  if (jsonCol >= 0 && jsonCol < row.length) {
    const raw = row[jsonCol];
    if (typeof raw === "string" && raw.trim().indexOf("{") === 0) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && (parsed.requisitionNo || parsed.id)) return parsed;
      } catch (e) {}
    }
  }
  // 備援：掃描該列其他儲存格是否存有被錯位寫入的完整請購 JSON
  for (let c = row.length - 1; c >= 0; c--) {
    if (c === jsonCol) continue;
    const cell = row[c];
    if (typeof cell === "string" && cell.trim().indexOf("{") === 0 && cell.indexOf("requisitionNo") !== -1) {
      try {
        const parsed = JSON.parse(cell);
        if (parsed && (parsed.requisitionNo || parsed.id)) return parsed;
      } catch (e) {}
    }
  }
  return null;
}

// 由試算表欄位還原請購單資料（JSON 欄位缺失時使用）
function rebuildItemFromRow_(row, cols, rowIndex) {
  const reqNo = cellStr_(row, cols.reqNo) || `EBB-${rowIndex || 1}`;
  const createdAt = (cols.createdAt >= 0 && cols.createdAt < row.length)
    ? formatCellDate_(row[cols.createdAt])
    : "";
  const applicantName = cellStr_(row, cols.applicantName) || "未具名";
  const applicantEmail = cellStr_(row, cols.applicantEmail);
  const rawCategory = cellStr_(row, cols.category).toLowerCase() || "consumable";
  const category = rawCategory === "chemical" ? "chemical" : rawCategory === "equipment" ? "equipment" : "consumable";
  const itemSummary = cellStr_(row, cols.itemSummary);
  const totalRaw = (cols.totalPrice >= 0 && cols.totalPrice < row.length) ? row[cols.totalPrice] : 0;
  const total = typeof totalRaw === "number" ? totalRaw : (parseFloat(String(totalRaw || "0").replace(/[^0-9.\-]/g, "")) || 0);
  const purpose = cellStr_(row, cols.purpose);
  const vendor = cellStr_(row, cols.vendor);
  const status = mapStatus(cellStr_(row, cols.status) || "pending_assistant");
  const purchaseProgress = mapProgress(cellStr_(row, cols.progress) || "pending_purchase");
  const subs = parseItemSummary(itemSummary, category, total, purpose, vendor);

  // 若試算表有獨立藥品資訊欄，還原至 chemicalDetails（供無 JSON 舊列或手動建檔列使用）
  const chemEnglishName = cellStr_(row, cols.chemEnglishName);
  const casNumber = cellStr_(row, cols.casNumber);
  const purity = cellStr_(row, cols.purity);
  const packageSize = cellStr_(row, cols.packageSize);
  const brand = cellStr_(row, cols.brand);
  const ghsMsds = cellStr_(row, cols.ghsMsds);
  const hasChemCols = !!(chemEnglishName || casNumber || purity || packageSize || brand || ghsMsds);

  let topChemDetails = undefined;
  if (category === "chemical" || hasChemCols) {
    const splitLines_ = function(val) {
      if (!val) return [];
      return val.split("\n").map(function(s) {
        const cleaned = s.replace(/^\d+[\.\、\)]\s*/, "").trim();
        return cleaned === "-" ? "" : cleaned;
      });
    };
    const enArr = splitLines_(chemEnglishName);
    const casArr = splitLines_(casNumber);
    const purArr = splitLines_(purity);
    const pkgArr = splitLines_(packageSize);
    const brdArr = splitLines_(brand);
    const ghsArr = splitLines_(ghsMsds);

    subs.forEach(function(sub, idx) {
      const enVal = enArr[idx] != null ? enArr[idx] : (subs.length === 1 ? chemEnglishName : "");
      const casVal = casArr[idx] != null ? casArr[idx] : (subs.length === 1 ? casNumber : "");
      const purVal = purArr[idx] != null ? purArr[idx] : (subs.length === 1 ? purity : "");
      const pkgVal = pkgArr[idx] != null ? pkgArr[idx] : (subs.length === 1 ? packageSize : "");
      const brdVal = brdArr[idx] != null ? brdArr[idx] : (subs.length === 1 ? brand : "");
      const rawGhs = ghsArr[idx] != null ? ghsArr[idx] : (subs.length === 1 ? ghsMsds : "");

      let msdsUrl = "";
      let ghsList = undefined;
      if (rawGhs) {
        const parts = rawGhs.split("|").map(function(p) { return p.trim(); });
        parts.forEach(function(p) {
          if (/^MSDS\s*:/i.test(p)) {
            msdsUrl = p.replace(/^MSDS\s*:/i, "").trim();
          } else if (p) {
            ghsList = p.split(",").map(function(x) { return x.trim(); }).filter(Boolean);
          }
        });
      }

      if (enVal || casVal || purVal || pkgVal || brdVal || ghsList || msdsUrl) {
        sub.chemicalDetails = {
          chemicalEnglishName: enVal || undefined,
          casNumber: casVal || undefined,
          purity: purVal || undefined,
          packageSize: pkgVal || undefined,
          brand: brdVal || undefined,
          ghsHazard: ghsList,
          msdsUrl: msdsUrl || undefined
        };
      }
    });
    if (subs[0] && subs[0].chemicalDetails) {
      topChemDetails = subs[0].chemicalDetails;
    }
  }

  return {
    id: `req_sheet_${reqNo.replace(/[^a-zA-Z0-9_-]/g, "")}_${rowIndex || 1}`,
    requisitionNo: reqNo,
    createdAt: createdAt || Utilities.formatDate(new Date(), "Asia/Taipei", "yyyy-MM-dd"),
    applicantName: applicantName,
    applicantEmail: applicantEmail,
    department: "EBB Lab",
    category: category,
    itemName: subs[0]?.itemName || itemSummary || "請購品項",
    quantity: subs[0]?.quantity || 1,
    unit: subs[0]?.unit || "件",
    estimatedUnitPrice: subs[0]?.estimatedUnitPrice || total,
    estimatedTotalPrice: total,
    purpose: purpose,
    vendorName: vendor,
    chemicalDetails: topChemDetails,
    status: status,
    purchaseProgress: purchaseProgress,
    purchaser: purchaseProgress === "postpayment" ? "postpayment" : "unassigned",
    items: subs
  };
}

// 採購人 -> 採購進程文字
function purchaserToProgress_(purchaser) {
  return purchaser === "student" ? "待請購人採購"
    : purchaser === "postpayment" ? "貨到後付款"
    : "待教授採購";
}

function statusToLabel_(status) {
  if (!status) return "";
  switch (String(status)) {
    case "pending_assistant": return "待Admin初審 (pending_assistant)";
    case "pending_professor": return "待教授終審 (pending_professor)";
    case "partially_approved": return "部分通過 (partially_approved)";
    case "approved": return "已核准待採購";
    case "rejected": return "已退回 (rejected)";
    case "purchased": return "已採購 (purchased)";
    default: return String(status);
  }
}

function progressToLabel_(progress) {
  if (!progress) return "";
  switch (String(progress)) {
    case "pending_purchase": return "待採購 (尚未購買)";
    case "student_purchased": return "請購人已買 (student_purchased)";
    case "professor_purchased": return "教授已買 (professor_purchased)";
    case "postpayment": return "貨到後付款 (postpayment)";
    case "delivered":
    case "arrived": return "已到貨 (delivered)";
    case "completed": return "採購完成 (completed)";
    default: return String(progress);
  }
}

// ======================================================================
// 狀態 / 解析
// ======================================================================

// 狀態字串映射
function mapStatus(statusStr) {
  if (!statusStr) return "pending_assistant";
  const s = String(statusStr).toLowerCase();
  if (s.includes("pending_professor") || s.includes("待教授")) return "pending_professor";
  if (s.includes("partially_approved") || s.includes("部分通過")) return "partially_approved";
  if (s.includes("approved") || s.includes("已核准") || s.includes("通過")) return "approved";
  if (s.includes("rejected") || s.includes("退回") || s.includes("不予通過")) return "rejected";
  if (s.includes("purchased") || s.includes("已採購") || s.includes("入庫")) return "purchased";
  return "pending_assistant";
}

// 採購進程字串映射（與前端 PurchaseProgressStatus 定義一致）
function mapProgress(progStr) {
  if (!progStr) return "pending_purchase";
  const s = String(progStr).toLowerCase();
  if (s.includes("completed") || s.includes("入庫") || s.includes("完成")) return "completed";
  if (s.includes("delivered") || s.includes("arrived") || s.includes("到貨")) return "delivered";
  if (s.includes("student_purchased") || s.includes("請購人已買") || s.includes("學生已買")) return "student_purchased";
  if (s.includes("professor_purchased") || s.includes("教授已買")) return "professor_purchased";
  if (s.includes("postpayment") || s.includes("貨到")) return "postpayment";
  return "pending_purchase";
}

// 解析品項摘要 (如 "1. NaOH (1 瓶)")
function parseItemSummary(summary, category, totalPrice, purpose, vendor) {
  if (!summary) {
    return [{
      id: "line_1",
      category: category,
      itemName: "請購品項",
      quantity: 1,
      unit: "件",
      estimatedUnitPrice: totalPrice,
      estimatedTotalPrice: totalPrice,
      purpose: purpose,
      vendorName: vendor,
      status: "pending_assistant"
    }];
  }

  const lines = summary.split("\n").map(l => l.trim()).filter(Boolean);
  const result = [];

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
      category: category,
      itemName: cleanLine || "品項",
      quantity: qty,
      unit: unit,
      estimatedUnitPrice: unitPrice,
      estimatedTotalPrice: lineTotal,
      purpose: purpose,
      vendorName: vendor,
      status: "pending_assistant"
    });
  });

  if (result.length === 0) {
    result.push({
      id: "line_1",
      category: category,
      itemName: summary,
      quantity: 1,
      unit: "件",
      estimatedUnitPrice: totalPrice,
      estimatedTotalPrice: totalPrice,
      purpose: purpose,
      vendorName: vendor,
      status: "pending_assistant"
    });
  }

  return result;
}

// ======================================================================
// 試算表輔助函式
// ======================================================================

// 回傳 JSON
function responseJSON(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

// 自動初始化工作表（可在編輯器直接選取 initSheets 按「執行」，亦會於 doGet / doPost / setupReplyTrigger 自動觸發）
function initSheets(ss) {
  const spreadsheet = ss || SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) return;

  // 若尚未建立「請購總表」，先檢查是否已有舊版自訂名稱的請購工作表（表頭含「請購單號」），避免覆蓋舊表
  let reqSheet = spreadsheet.getSheetByName(CONFIG.SHEET_NAME_REQUESTS);
  if (!reqSheet) {
    const legacySheet = findLegacyRequestSheet_(spreadsheet);
    if (legacySheet) {
      reqSheet = legacySheet;
    } else {
      reqSheet = getOrCreateSheet(spreadsheet, CONFIG.SHEET_NAME_REQUESTS, DEFAULT_REQUEST_HEADERS);
    }
  }
  ensureRequestSheetHeaders_(reqSheet);

  const purchasedSheet = getOrCreateSheet(spreadsheet, CONFIG.SHEET_NAME_PURCHASED, DEFAULT_PURCHASED_HEADERS);
  ensurePurchasedSheetHeaders_(purchasedSheet);
}

// 尋找表頭已包含「請購單號」的既有工作表（相容舊版非預設名稱試算表）
function findLegacyRequestSheet_(ss) {
  const sheets = ss.getSheets();
  for (let i = 0; i < sheets.length; i++) {
    const sh = sheets[i];
    if (sh.getName() === CONFIG.SHEET_NAME_PURCHASED) continue;
    const lastCol = sh.getLastColumn();
    if (lastCol === 0) continue;
    const firstRow = sh.getRange(1, 1, 1, lastCol).getValues()[0];
    const hasReqHeader = firstRow.some(function(cell) {
      const norm = normalizeHeader_(cell);
      return norm === "請購單號" || norm === "單號";
    });
    if (hasReqHeader) return sh;
  }
  return null;
}

// 取得請購總表（找不到時退回含請購表頭的舊表或第一張工作表）
function getRequestSheet_(ss) {
  let sheet = ss.getSheetByName(CONFIG.SHEET_NAME_REQUESTS);
  if (!sheet) {
    sheet = findLegacyRequestSheet_(ss);
  }
  if (!sheet) {
    const sheets = ss.getSheets();
    if (sheets && sheets.length > 0) sheet = sheets[0];
  }
  return sheet;
}

// 取得或建立工作表
function getOrCreateSheet(ss, name, defaultHeaders) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  if (sheet.getLastRow() === 0 && defaultHeaders && defaultHeaders.length > 0) {
    sheet.appendRow(defaultHeaders);
    sheet.getRange(1, 1, 1, defaultHeaders.length).setBackground("#e8f0fe").setFontWeight("bold");
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// 更新請購單狀態（依表頭動態找欄位，完全不受欄位位移或全半形括號影響）
function updateSheetRowStatus(ss, sheetName, reqNo, newStatus, newProgress, updatedItem, syncAllFields) {
  let sheet = sheetName === CONFIG.SHEET_NAME_REQUESTS ? getRequestSheet_(ss) : ss.getSheetByName(sheetName);
  if (!sheet) return;

  const headers = ensureRequestSheetHeaders_(sheet);
  const data = sheet.getDataRange().getValues();
  if (!data || data.length <= 1) return;

  const cols = getRequestSheetCols_(headers);

  for (let i = 1; i < data.length; i++) {
    if (cellStr_(data[i], cols.reqNo) === String(reqNo).trim()) {
      const rowNum = i + 1;

      if (syncAllFields && updatedItem) {
        const itemSummary = buildItemSummary_(updatedItem);
        const isOver3000 = (Number(updatedItem.estimatedTotalPrice) || 0) >= 3000;
        const modeLabel = isOver3000
          ? "達3,000元(需附多家比價，Admin初審後送教授終審)"
          : "未滿3,000元小額(免比價，Admin初審後送教授終審)";

        if (cols.applicantName >= 0) sheet.getRange(rowNum, cols.applicantName + 1).setValue(updatedItem.applicantName || "");
        if (cols.applicantEmail >= 0) sheet.getRange(rowNum, cols.applicantEmail + 1).setValue(updatedItem.applicantEmail || "");
        if (cols.category >= 0) sheet.getRange(rowNum, cols.category + 1).setValue(updatedItem.category || "");
        if (cols.itemSummary >= 0) sheet.getRange(rowNum, cols.itemSummary + 1).setValue(itemSummary);
        if (cols.totalPrice >= 0) sheet.getRange(rowNum, cols.totalPrice + 1).setValue(Number(updatedItem.estimatedTotalPrice) || 0);
        if (cols.budgetProject >= 0 && updatedItem.budgetProject != null) sheet.getRange(rowNum, cols.budgetProject + 1).setValue(updatedItem.budgetProject);
        if (cols.purpose >= 0) sheet.getRange(rowNum, cols.purpose + 1).setValue(updatedItem.purpose || "");
        if (cols.vendor >= 0) sheet.getRange(rowNum, cols.vendor + 1).setValue(updatedItem.vendorName || updatedItem.platform || "");
        if (cols.modeLabel >= 0) sheet.getRange(rowNum, cols.modeLabel + 1).setValue(modeLabel);
      }

      // 只要有傳入完整 item，一併同步藥品詳細欄位（編輯或審核舊單時皆自動補齊）
      if (updatedItem) {
        const chemFields = getChemicalSummaryFields_(updatedItem);
        const hasChemData = !!(chemFields.englishName || chemFields.casNumber || chemFields.purity || chemFields.packageSize || chemFields.brand || chemFields.hazardMsds);
        if (syncAllFields || hasChemData) {
          if (cols.chemEnglishName >= 0) sheet.getRange(rowNum, cols.chemEnglishName + 1).setValue(chemFields.englishName);
          if (cols.casNumber >= 0) sheet.getRange(rowNum, cols.casNumber + 1).setNumberFormat("@").setValue(chemFields.casNumber);
          if (cols.purity >= 0) sheet.getRange(rowNum, cols.purity + 1).setValue(chemFields.purity);
          if (cols.packageSize >= 0) sheet.getRange(rowNum, cols.packageSize + 1).setValue(chemFields.packageSize);
          if (cols.brand >= 0) sheet.getRange(rowNum, cols.brand + 1).setValue(chemFields.brand);
          if (cols.ghsMsds >= 0) sheet.getRange(rowNum, cols.ghsMsds + 1).setValue(chemFields.hazardMsds);
        }
      }

      if (newStatus && cols.status >= 0) sheet.getRange(rowNum, cols.status + 1).setValue(newStatus);
      if (newProgress && cols.progress >= 0) sheet.getRange(rowNum, cols.progress + 1).setValue(newProgress);
      if (updatedItem && cols.json >= 0) sheet.getRange(rowNum, cols.json + 1).setValue(JSON.stringify(updatedItem));
      break;
    }
  }
}

// 寫入已核准進程表（依實際表頭動態寫入，並跳過退回品項與避免重複寫入；若為藥品同步寫入藥品欄位）
function logApprovedItemToProgressSheet(ss, item) {
  const sheet = getOrCreateSheet(ss, CONFIG.SHEET_NAME_PURCHASED, DEFAULT_PURCHASED_HEADERS);
  const headers = ensurePurchasedSheetHeaders_(sheet);
  const data = sheet.getDataRange().getValues();
  const cols = getPurchasedSheetCols_(headers);

  // 若此請購單已存在於「已核准採購進程」，不重複新增
  for (let i = 1; i < data.length; i++) {
    if (cellStr_(data[i], cols.reqNo) === String(item.requisitionNo || "").trim()) {
      return;
    }
  }

  const purchaserLabel = item.purchaser === "student" ? "請購人 (學生)" : item.purchaser === "postpayment" ? "貨到後付款" : "教授本人";
  const dateStr = Utilities.formatDate(new Date(), "Asia/Taipei", "yyyy/MM/dd");
  const initialProgress = item.purchaser === "postpayment" ? "貨到後付款 (postpayment)" : "待採購 (尚未購買)";

  const lines = (item.items && item.items.length > 0)
    ? item.items.filter(function(sub) { return sub.status !== "rejected"; })
    : [item];

  lines.forEach(function(sub) {
    const cd = sub.chemicalDetails || (lines.length === 1 ? item.chemicalDetails : null) || {};
    const isChem = (sub.category === "chemical") || (!sub.category && item.category === "chemical") || !!(cd.casNumber || cd.chemicalEnglishName || cd.purity || cd.packageSize);

    const maxCol = Math.max(headers.length, DEFAULT_PURCHASED_HEADERS.length);
    const row = new Array(maxCol).fill("");
    if (cols.reqNo >= 0) row[cols.reqNo] = item.requisitionNo || "";
    if (cols.approvedDate >= 0) row[cols.approvedDate] = dateStr;
    if (cols.itemName >= 0) row[cols.itemName] = sub.itemName || item.itemName || "";
    if (cols.qtyUnit >= 0) row[cols.qtyUnit] = `${sub.quantity || 1} ${sub.unit || "件"}`;
    if (cols.purchaser >= 0) row[cols.purchaser] = purchaserLabel;
    if (cols.progress >= 0) row[cols.progress] = initialProgress;
    if (cols.actualPrice >= 0) row[cols.actualPrice] = Number(sub.estimatedTotalPrice || item.estimatedTotalPrice) || 0;
    if (cols.note >= 0) row[cols.note] = sub.productUrl || item.productUrl || "";
    if (cols.applicantName >= 0) row[cols.applicantName] = item.applicantName || "";
    if (cols.vendor >= 0) row[cols.vendor] = sub.vendorName || item.vendorName || "";

    if (isChem) {
      if (cols.chemEnglishName >= 0) row[cols.chemEnglishName] = String(cd.chemicalEnglishName || "").trim();
      if (cols.casNumber >= 0) row[cols.casNumber] = String(cd.casNumber || "").trim();
      if (cols.purity >= 0) row[cols.purity] = String(cd.purity || "").trim();
      if (cols.packageSize >= 0) row[cols.packageSize] = String(cd.packageSize || "").trim();
      if (cols.brand >= 0) row[cols.brand] = String(cd.brand || "").trim();
    }

    sheet.appendRow(row);
    if (isChem && cols.casNumber >= 0 && row[cols.casNumber]) {
      sheet.getRange(sheet.getLastRow(), cols.casNumber + 1).setNumberFormat("@").setValue(row[cols.casNumber]);
    }
  });
}

// 更新採購進程工作表（依實際表頭動態找欄位）
function updateProgressSheet(ss, reqNo, progress, purchaser, note, actualPrice, invoiceNo) {
  const sheet = getOrCreateSheet(ss, CONFIG.SHEET_NAME_PURCHASED, DEFAULT_PURCHASED_HEADERS);
  const data = sheet.getDataRange().getValues();
  if (!data || data.length <= 1) return;

  const headers = data[0].map(function(h) { return String(h || "").trim(); });
  const cols = getPurchasedSheetCols_(headers);

  for (let i = 1; i < data.length; i++) {
    if (cellStr_(data[i], cols.reqNo) === String(reqNo).trim()) {
      const rowNum = i + 1;
      if (purchaser && cols.purchaser >= 0) sheet.getRange(rowNum, cols.purchaser + 1).setValue(purchaser);
      if (progress && cols.progress >= 0) sheet.getRange(rowNum, cols.progress + 1).setValue(progress);
      if (actualPrice != null && cols.actualPrice >= 0) sheet.getRange(rowNum, cols.actualPrice + 1).setValue(Number(actualPrice) || 0);
      if (invoiceNo && cols.invoiceNo >= 0) sheet.getRange(rowNum, cols.invoiceNo + 1).setValue(invoiceNo);
      if (note && cols.note >= 0) sheet.getRange(rowNum, cols.note + 1).setValue(note);
    }
  }
}

// 依請購單號刪除對應列（由下往上刪除，避免列號位移）
function deleteSheetRowsByRequisitionNo_(ss, sheetName, reqNo) {
  const sheet = sheetName === CONFIG.SHEET_NAME_REQUESTS ? getRequestSheet_(ss) : ss.getSheetByName(sheetName);
  if (!sheet) return;
  const data = sheet.getDataRange().getValues();
  if (!data || data.length <= 1) return;

  const headers = data[0].map(function(h) { return String(h || "").trim(); });
  const reqCol = findHeaderIndex_(headers, ["請購單號", "單號"], 0);
  const target = String(reqNo || "").trim();

  for (let i = data.length - 1; i >= 1; i--) {
    if (cellStr_(data[i], reqCol) === target) {
      sheet.deleteRow(i + 1);
    }
  }
}

// ======================================================================
// 郵件通知
// ======================================================================

// 1. 請購人提交 -> 發信通知 Admin 初審
function sendMailToAdminOnSubmit(item, itemSummary, isOver3000) {
  try {
    const policyDesc = isOver3000
      ? "★ 單價或總額達 3,000 元以上（依規定需檢附多家廠商詢價比價，初審後呈送教授審核）"
      : "★ 小額請購（總額未滿 3,000 元，單一廠商免比價，初審後呈送教授審核）";

    const subject = `[${CONFIG.LAB_NAME}] 新請購單待審：${item.requisitionNo} - ${item.applicantName} (${isOver3000 ? "≥3000元" : "小額"})`;
    const body = `
      <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333;">
        <h2 style="color: #1b4372;">EBB Lab 新請購申請通知 (Admin 初審)</h2>
        <p>實驗室成員 <strong>${item.applicantName}</strong> (${item.applicantEmail}) 已提交請購申請：</p>
        <div style="background-color: #f8f9fa; border-left: 4px solid #1b4372; padding: 10px 14px; margin: 12px 0;">
          <strong>採購規範路徑：</strong> ${policyDesc}
        </div>
        <table style="border-collapse: collapse; width: 100%; max-width: 600px; margin: 16px 0;">
          <tr style="background-color: #f5f5f5;"><td style="padding: 8px; border: 1px solid #ddd; font-weight: bold;">請購單號</td><td style="padding: 8px; border: 1px solid #ddd;">${item.requisitionNo}</td></tr>
          <tr><td style="padding: 8px; border: 1px solid #ddd; font-weight: bold;">申請品項</td><td style="padding: 8px; border: 1px solid #ddd; white-space: pre-wrap;">${itemSummary}</td></tr>
          <tr style="background-color: #f5f5f5;"><td style="padding: 8px; border: 1px solid #ddd; font-weight: bold;">預估總額</td><td style="padding: 8px; border: 1px solid #ddd; font-weight: bold; color: #1b4372;">NT$ ${Number(item.estimatedTotalPrice).toLocaleString()}</td></tr>
          <tr><td style="padding: 8px; border: 1px solid #ddd; font-weight: bold;">建議廠商/平台</td><td style="padding: 8px; border: 1px solid #ddd;">${item.vendorName || item.platform || "無"}</td></tr>
          <tr style="background-color: #f5f5f5;"><td style="padding: 8px; border: 1px solid #ddd; font-weight: bold;">請購目的</td><td style="padding: 8px; border: 1px solid #ddd;">${item.purpose || "無"}</td></tr>
        </table>
        <p>請 Admin 登入系統進行初審；初審合格後系統將自動發送簽核信給教授終審。</p>
      </div>
    `;
    MailApp.sendEmail({
      to: CONFIG.ADMIN_EMAIL,
      subject: subject,
      htmlBody: body
    });
  } catch (err) {
    Logger.log("Failed to send admin submit email: " + err);
  }
}

// 2. Admin 退回請購單 -> 直接發信通知請購人（不通知教授）
function sendRejectionEmailToApplicant(item, reason) {
  if (!item.applicantEmail) return;
  try {
    const subject = `[${CONFIG.LAB_NAME}] 請購退回通知：單號 ${item.requisitionNo} 初審未通過說明`;
    const body = `
      <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333;">
        <h2 style="color: #b91c1c;">EBB Lab 請購單初審退回通知</h2>
        <p> <strong>${item.applicantName}</strong> 您好：</p>
        <p>您於系統申請之請購單 <strong>${item.requisitionNo} (${item.itemName})</strong> 經 Admin 初審未通過，原因說明如下：</p>
        <div style="background-color: #fef2f2; border-left: 4px solid #b91c1c; padding: 10px 14px; margin: 12px 0;">
          <strong>退回原因：</strong> ${reason}
        </div>
        <p>請根據審核意見調整品項規格、比價證明或相關資訊後，重新至系統提交申請。</p>
      </div>
    `;
    MailApp.sendEmail({
      to: item.applicantEmail,
      cc: CONFIG.ADMIN_EMAIL,
      subject: subject,
      htmlBody: body
    });
  } catch (err) {
    Logger.log("Failed to send rejection email: " + err);
  }
}

// 3. Admin 初審通過 -> 發送 Mail 給教授終審（附品項明細，教授直接回信，抄送 admin 與請購人）
function sendMailToProfessorOnForward(item) {
  try {
    const isOver3000 = (Number(item.estimatedTotalPrice) || 0) >= 3000;
    const policyDesc = isOver3000
      ? "★ 單價或總額達 3,000 元以上（已依規定檢附詢價/比價資訊）"
      : "★ 小額請購（總額未滿 3,000 元，單一廠商免附多家比價）";

    const itemsList = item.items && item.items.length > 0 ? item.items : [item];
    const itemsTableRows = itemsList.map((it, idx) => {
      const specParts = [];
      if (it.chemicalDetails && it.chemicalDetails.chemicalEnglishName) specParts.push(it.chemicalDetails.chemicalEnglishName);
      if (it.chemicalDetails && it.chemicalDetails.casNumber) specParts.push("CAS: " + it.chemicalDetails.casNumber);
      if (it.chemicalDetails && it.chemicalDetails.purity) specParts.push(it.chemicalDetails.purity);
      if (it.chemicalDetails && it.chemicalDetails.packageSize) specParts.push(it.chemicalDetails.packageSize);
      if (it.chemicalDetails && it.chemicalDetails.brand) specParts.push(it.chemicalDetails.brand);
      if (it.consumableDetails && it.consumableDetails.specModel) specParts.push(it.consumableDetails.specModel);
      if (it.equipmentDetails && it.equipmentDetails.modelNumber) specParts.push(it.equipmentDetails.modelNumber);
      const specText = specParts.length > 0 ? specParts.join(" / ") : (it.specModel || "標準規格");

      return `
      <tr style="${idx % 2 === 1 ? 'background-color: #f9fafb;' : ''}">
        <td style="padding: 6px 8px; border: 1px solid #e5e7eb;">${idx + 1}</td>
        <td style="padding: 6px 8px; border: 1px solid #e5e7eb; font-weight: bold;">${esc_(it.itemName)}</td>
        <td style="padding: 6px 8px; border: 1px solid #e5e7eb;">${esc_(specText)}</td>
        <td style="padding: 6px 8px; border: 1px solid #e5e7eb; text-align: center;">${it.quantity} ${esc_(it.unit || "件")}</td>
        <td style="padding: 6px 8px; border: 1px solid #e5e7eb; text-align: right; font-family: monospace;">NT$ ${(Number(it.estimatedTotalPrice) || 0).toLocaleString()}</td>
        <td style="padding: 6px 8px; border: 1px solid #e5e7eb;">${esc_(it.vendorName || "自選")}</td>
      </tr>
    `;
    }).join("");

    const subject = `[${CONFIG.LAB_NAME}] 請購簽核：單號 ${item.requisitionNo} - ${item.applicantName} 申請 (預估 NT$ ${Number(item.estimatedTotalPrice).toLocaleString()})`;
    const htmlBody = `
      <div style="font-family: Arial, 'Microsoft JhengHei', sans-serif; line-height: 1.6; color: #1e293b; max-width: 700px; margin: 0 auto; border: 1px solid #cbd5e1; border-radius: 4px; overflow: hidden;">
        <!-- Header -->
        <div style="background-color: #1b4372; color: #ffffff; padding: 16px 20px;">
          <h2 style="margin: 0; font-size: 18px; letter-spacing: 0.5px;">國立中山大學 EBB Lab 請購審核簽呈</h2>
          <div style="font-size: 12px; color: #cbd5e1; margin-top: 4px;">請購單號：<strong>${item.requisitionNo}</strong> ｜ 申請人：${item.applicantName} ｜ 總額：NT$ ${Number(item.estimatedTotalPrice).toLocaleString()}</div>
        </div>

        <!-- Content -->
        <div style="padding: 20px;">
          <p style="margin-top: 0;">張教授您好：</p>
          <p>實驗室成員 <strong>${item.applicantName}</strong> (${item.applicantEmail}) 已提交請購單，經 Admin 初審合格轉呈您終審核定：</p>

          <div style="background-color: #f8fafc; border-left: 4px solid #1b4372; padding: 10px 14px; margin: 14px 0; font-size: 13px;">
            <strong>採購規範：</strong> ${policyDesc}<br/>
            <strong>請購目的：</strong> ${item.purpose || "無"}<br/>
            <strong>Admin 初審意見：</strong> ${item.assistantReview?.comment || "初審合格，轉呈教授終審。"}
          </div>

          <!-- Items Table -->
          <h3 style="font-size: 14px; color: #1b4372; margin-top: 18px; margin-bottom: 8px; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px;">
            【標準請購單品項清單明細】
          </h3>
          <table style="border-collapse: collapse; width: 100%; font-size: 12px; margin-bottom: 18px;">
            <thead>
              <tr style="background-color: #f1f5f9; text-align: left;">
                <th style="padding: 6px 8px; border: 1px solid #cbd5e1; width: 30px;">#</th>
                <th style="padding: 6px 8px; border: 1px solid #cbd5e1;">品項名稱</th>
                <th style="padding: 6px 8px; border: 1px solid #cbd5e1;">規格/型號</th>
                <th style="padding: 6px 8px; border: 1px solid #cbd5e1; text-align: center;">數量</th>
                <th style="padding: 6px 8px; border: 1px solid #cbd5e1; text-align: right;">預估金額</th>
                <th style="padding: 6px 8px; border: 1px solid #cbd5e1;">廠商/平台</th>
              </tr>
            </thead>
            <tbody>
              ${itemsTableRows}
            </tbody>
          </table>

          <!-- Reply Instructions -->
          <div style="background-color: #eff6ff; border: 1px solid #bfdbfe; border-radius: 4px; padding: 16px; margin: 18px 0;">
            <h3 style="margin-top: 0; font-size: 14px; color: #1e40af; border-bottom: 1px solid #bfdbfe; padding-bottom: 6px;">
              【教授簽核方式：直接回覆本信】
            </h3>
            <p style="font-size: 13px; color: #1e3a8a; margin: 0 0 10px 0;">
              請直接按「回覆」，在信件<strong>最上方第一行</strong>輸入以下任一種即可（本信不含任何連結）：
            </p>
            <div style="background-color: #ffffff; border: 1px solid #e2e8f0; padding: 10px; font-family: monospace; font-size: 12px; line-height: 1.8; color: #334155;">
              核准　　　　　　（預設：請購人自購）<br/>
              核准 貨到後付款<br/>
              核准 教授統購<br/>
              退回：（請寫退回原因）
            </div>
            <p style="font-size: 12px; color: #64748b; margin: 10px 0 0 0;">
              系統約 5 分鐘內自動處理，並通知請購人、抄送 Admin。
            </p>
          </div>
        </div>
      </div>
    `;

    MailApp.sendEmail({
      to: CONFIG.PROFESSOR_EMAIL,
      cc: [CONFIG.ADMIN_EMAIL, item.applicantEmail].filter(Boolean).join(","),
      replyTo: CONFIG.ADMIN_EMAIL,
      subject: subject,
      htmlBody: htmlBody
    });
  } catch (err) {
    Logger.log("Failed to send professor forward email: " + err);
  }
}

// 4. 教授核准回覆 -> 發信給請購人，同時抄送 admin (CC)
function sendApprovalEmailToApplicantAndAdmin(item) {
  if (!item.applicantEmail) return;
  try {
    const purchaserText = item.purchaser === "student" ? "由申請人 (學生) 自行採購" : item.purchaser === "postpayment" ? "貨到後付款 (廠商請款)" : "由教授統籌採購";
    const subject = `[${CONFIG.LAB_NAME}] 請購核准通知：單號 ${item.requisitionNo} 已獲教授簽可通過`;
    const body = `
      <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333;">
        <h2 style="color: #1b4372;">EBB Lab 請購單審批通過</h2>
        <p> <strong>${item.applicantName}</strong> 您好：</p>
        <p>您的請購單 <strong>${item.requisitionNo} (${item.itemName})</strong> 已獲教授終審簽可通過！</p>
        <div style="background-color: #e8f5e9; border-left: 4px solid #2e7d32; padding: 10px 14px; margin: 12px 0;">
          <strong>採購指派：</strong> ${purchaserText}<br/>
          ${item.professorReview?.comment ? `<strong>教授簽核意見：</strong> ${esc_(item.professorReview.comment)}` : "<strong>教授簽核意見：</strong> 准予採購"}
        </div>
        <p style="margin-top: 16px;">請依照指定廠商或規範辦理採購。採購完成後，請前往系統更新採購進程。</p>
        <p style="color: #64748b; font-size: 12px;">※ 本通知信已同步抄送實驗室 Admin (${CONFIG.ADMIN_EMAIL})。</p>
      </div>
    `;
    MailApp.sendEmail({
      to: item.applicantEmail,
      cc: CONFIG.ADMIN_EMAIL,
      subject: subject,
      htmlBody: body
    });
  } catch (err) {
    Logger.log("Failed to send applicant approval email: " + err);
  }
}

// 5. 教授退回回覆 -> 發信給請購人，同時抄送 admin (CC)
function sendProfessorRejectionEmail(item) {
  if (!item.applicantEmail) return;
  try {
    const subject = `[${CONFIG.LAB_NAME}] 請購退回通知：單號 ${item.requisitionNo} 教授退回說明`;
    const body = `
      <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333;">
        <h2 style="color: #b91c1c;">EBB Lab 請購單退回通知</h2>
        <p> <strong>${item.applicantName}</strong> 您好：</p>
        <p>您的請購單 <strong>${item.requisitionNo} (${item.itemName})</strong> 經教授審核暫不通過，退回原因說明如下：</p>
        <div style="background-color: #fef2f2; border-left: 4px solid #b91c1c; padding: 10px 14px; margin: 12px 0;">
          <strong>退回原因：</strong> ${item.professorReview?.comment ? esc_(item.professorReview.comment) : "規格不符或暫不採購。"}
        </div>
        <p>如有任何疑問，請與admin或教授進一步討論。</p>
      </div>
    `;
    MailApp.sendEmail({
      to: item.applicantEmail,
      cc: CONFIG.ADMIN_EMAIL,
      subject: subject,
      htmlBody: body
    });
  } catch (err) {
    Logger.log("Failed to send professor rejection email: " + err);
  }
}