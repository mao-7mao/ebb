/**
 * EBB Lab 外借藥品登記系統 (External Chemical Borrowing Log)
 * Google Apps Script 後端程式 (Code.gs)
 *
 * 部署方式：
 * 1. 開啟一個新的 Google 試算表 (Google Sheets)
 * 2. 點選上方「擴充功能」->「Apps Script」
 * 3. 將此檔案內容貼入 Code.gs (或 程式碼.gs)
 * 4. 在左側新增 HTML 檔案，命名為 Index (即 Index.html)，貼入對應 HTML 內容
 * 5. 點選右上角「部署」->「新增部署作業」->「網頁應用程式」
 *    - 執行身分：我 (Me)
 *    - 誰可以存取：任何人 (Anyone)
 * 6. 複製產生的 /exec 網址，貼入 EBB Lab 網站的外借藥品設定即可。
 */

const SHEET_NAME = '藥品外借紀錄';

const HEADERS = [
  '紀錄編號 (ID)',
  '登記時間 (Timestamp)',
  '借用日期 (Borrow Date)',
  '借用人 (Borrower)',
  '聯絡方式 (Contact)',
  '借用課題組 (Research Group)',
  '藥品名稱 (Chemical Name)',
  'CAS / 規格 (CAS / Spec)',
  '用量 (Amount)',
  '單位 (Unit)',
  '是否為毒化物 (Toxic)',
  '毒化物用途說明 (Toxic Purpose)',
  'EBB 經手人 (Handler)',
  '備註 (Notes)'
];

function doGet() {
  setupSheet_();
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('EBB Lab 外借藥品登記 | External Chemical Borrowing')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/**
 * 自動初始化工作表與標題列格式
 */
function setupSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
  }

  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    const headerRange = sheet.getRange(1, 1, 1, HEADERS.length);
    headerRange
      .setBackground('#1b4372')
      .setFontColor('#ffffff')
      .setFontWeight('bold')
      .setHorizontalAlignment('center')
      .setVerticalAlignment('middle');
    sheet.setFrozenRows(1);
    sheet.setRowHeight(1, 34);

    // 設定建議欄寬
    const widths = [145, 160, 115, 110, 140, 175, 195, 130, 85, 80, 115, 240, 110, 180];
    widths.forEach(function (w, idx) {
      sheet.setColumnWidth(idx + 1, w);
    });
  }

  return sheet;
}

/**
 * 格式化日期或時間字串
 */
function formatCellDate_(value, pattern) {
  if (!value) return '';
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, Session.getScriptTimeZone() || 'Asia/Taipei', pattern);
  }
  return String(value).trim();
}

/**
 * 判斷是否為毒化物
 */
function parseToxicFlag_(value) {
  const s = String(value || '').trim().toLowerCase();
  return s === '是' || s === 'yes' || s === 'true' || s === '是 (yes)' || s === 'y';
}

/**
 * 產生唯一紀錄編號 (例如 CL-20261216-001)
 */
function generateRecordId_(sheet) {
  const tz = Session.getScriptTimeZone() || 'Asia/Taipei';
  const todayStr = Utilities.formatDate(new Date(), tz, 'yyyyMMdd');
  const prefix = 'CL-' + todayStr + '-';
  const lastRow = sheet.getLastRow();
  let maxSeq = 0;

  if (lastRow > 1) {
    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (let i = 0; i < ids.length; i++) {
      const id = String(ids[i][0] || '');
      if (id.indexOf(prefix) === 0) {
        const seq = parseInt(id.substring(prefix.length), 10);
        if (!isNaN(seq) && seq > maxSeq) {
          maxSeq = seq;
        }
      }
    }
  }

  const nextSeq = ('000' + (maxSeq + 1)).slice(-3);
  return prefix + nextSeq;
}

/**
 * 讀取所有藥品借用紀錄
 */
function getLoanRecords() {
  const sheet = setupSheet_();
  const lastRow = sheet.getLastRow();
  const tz = Session.getScriptTimeZone() || 'Asia/Taipei';
  const currentMonth = Utilities.formatDate(new Date(), tz, 'yyyy-MM');

  if (lastRow <= 1) {
    return {
      ok: true,
      records: [],
      stats: { total: 0, thisMonth: 0, toxicCount: 0, groupCount: 0 },
      suggestions: { groups: [], chemicals: [] }
    };
  }

  const values = sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getValues();
  const records = [];
  const groupSet = {};
  const chemicalSet = {};
  let thisMonthCount = 0;
  let toxicCount = 0;

  for (let i = 0; i < values.length; i++) {
    const row = values[i];
    const id = String(row[0] || '').trim();
    const borrower = String(row[3] || '').trim();
    const chemicalName = String(row[6] || '').trim();
    if (!id && !borrower && !chemicalName) continue;

    const borrowDate = formatCellDate_(row[2], 'yyyy-MM-dd');
    const isToxic = parseToxicFlag_(row[10]);
    const group = String(row[5] || '').trim();

    if (borrowDate.indexOf(currentMonth) === 0) thisMonthCount++;
    if (isToxic) toxicCount++;
    if (group) groupSet[group] = true;
    if (chemicalName) chemicalSet[chemicalName] = true;

    records.push({
      id: id || ('ROW-' + (i + 2)),
      timestamp: formatCellDate_(row[1], 'yyyy-MM-dd HH:mm:ss'),
      borrowDate: borrowDate,
      borrower: borrower,
      contact: String(row[4] || '').trim(),
      researchGroup: group,
      chemicalName: chemicalName,
      casSpec: String(row[7] || '').trim(),
      amount: String(row[8] || '').trim(),
      unit: String(row[9] || '').trim(),
      isToxic: isToxic,
      toxicPurpose: String(row[11] || '').trim(),
      handler: String(row[12] || '').trim(),
      notes: String(row[13] || '').trim()
    });
  }

  // 依最新登記時間由新到舊排序
  records.reverse();

  return {
    ok: true,
    records: records,
    stats: {
      total: records.length,
      thisMonth: thisMonthCount,
      toxicCount: toxicCount,
      groupCount: Object.keys(groupSet).length
    },
    suggestions: {
      groups: Object.keys(groupSet).sort(),
      chemicals: Object.keys(chemicalSet).sort()
    }
  };
}

/**
 * 驗證送出欄位
 */
function validatePayload_(payload) {
  if (!payload || typeof payload !== 'object') {
    throw new Error('無效的資料格式 / Invalid payload');
  }

  const borrower = String(payload.borrower || '').trim();
  const researchGroup = String(payload.researchGroup || '').trim();
  const chemicalName = String(payload.chemicalName || '').trim();
  const amount = String(payload.amount || '').trim();
  const unit = String(payload.unit || '').trim();
  const isToxic = payload.isToxic === true || parseToxicFlag_(payload.isToxic);
  const toxicPurpose = String(payload.toxicPurpose || '').trim();

  if (!borrower) throw new Error('請填寫借用人姓名 / Borrower name is required.');
  if (!researchGroup) throw new Error('請填寫借用課題組或實驗室 / Research group is required.');
  if (!chemicalName) throw new Error('請填寫借用藥品名稱 / Chemical name is required.');
  if (!amount) throw new Error('請填寫借用用量 / Amount is required.');
  if (!unit) throw new Error('請選擇用量單位 / Unit is required.');
  if (isToxic && !toxicPurpose) {
    throw new Error('此藥品為毒化物，必須填寫用途說明 / Usage purpose is required for toxic chemicals.');
  }

  const tz = Session.getScriptTimeZone() || 'Asia/Taipei';
  const borrowDate = String(payload.borrowDate || '').trim() || Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');

  return {
    borrowDate: borrowDate,
    borrower: borrower,
    contact: String(payload.contact || '').trim(),
    researchGroup: researchGroup,
    chemicalName: chemicalName,
    casSpec: String(payload.casSpec || '').trim(),
    amount: amount,
    unit: unit,
    isToxic: isToxic,
    toxicPurpose: isToxic ? toxicPurpose : '',
    handler: String(payload.handler || '').trim(),
    notes: String(payload.notes || '').trim()
  };
}

/**
 * 套用單列樣式（毒化物標記淡琥珀色底以利稽核）
 */
function styleRow_(sheet, rowIndex, isToxic) {
  const range = sheet.getRange(rowIndex, 1, 1, HEADERS.length);
  range.setVerticalAlignment('middle');
  if (isToxic) {
    range.setBackground('#fef3c7');
    sheet.getRange(rowIndex, 11).setFontColor('#b45309').setFontWeight('bold');
  } else {
    range.setBackground(null);
    sheet.getRange(rowIndex, 11).setFontColor('#334155').setFontWeight('normal');
  }
}

/**
 * 新增一筆藥品借用紀錄
 */
function submitLoanRecord(payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const clean = validatePayload_(payload);
    const sheet = setupSheet_();
    const tz = Session.getScriptTimeZone() || 'Asia/Taipei';
    const timestamp = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm:ss');
    const id = generateRecordId_(sheet);

    const rowValues = [
      id,
      timestamp,
      clean.borrowDate,
      clean.borrower,
      clean.contact,
      clean.researchGroup,
      clean.chemicalName,
      clean.casSpec,
      clean.amount,
      clean.unit,
      clean.isToxic ? '是 (Yes)' : '否 (No)',
      clean.toxicPurpose,
      clean.handler,
      clean.notes
    ];

    sheet.appendRow(rowValues);
    const newRowIndex = sheet.getLastRow();
    styleRow_(sheet, newRowIndex, clean.isToxic);

    return {
      ok: true,
      record: Object.assign({ id: id, timestamp: timestamp }, clean)
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 編輯既有紀錄
 */
function updateLoanRecord(payload) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const targetId = String((payload && payload.id) || '').trim();
    if (!targetId) throw new Error('缺少紀錄編號 / Missing record ID.');

    const clean = validatePayload_(payload);
    const sheet = setupSheet_();
    const lastRow = sheet.getLastRow();
    if (lastRow <= 1) throw new Error('找不到該筆紀錄 / Record not found.');

    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    let targetRow = -1;
    for (let i = 0; i < ids.length; i++) {
      if (String(ids[i][0] || '').trim() === targetId) {
        targetRow = i + 2;
        break;
      }
    }

    if (targetRow === -1) throw new Error('找不到該筆紀錄 / Record not found.');

    const existingTimestamp = formatCellDate_(sheet.getRange(targetRow, 2).getValue(), 'yyyy-MM-dd HH:mm:ss');
    const updatedRow = [
      targetId,
      existingTimestamp,
      clean.borrowDate,
      clean.borrower,
      clean.contact,
      clean.researchGroup,
      clean.chemicalName,
      clean.casSpec,
      clean.amount,
      clean.unit,
      clean.isToxic ? '是 (Yes)' : '否 (No)',
      clean.toxicPurpose,
      clean.handler,
      clean.notes
    ];

    sheet.getRange(targetRow, 1, 1, HEADERS.length).setValues([updatedRow]);
    styleRow_(sheet, targetRow, clean.isToxic);

    return {
      ok: true,
      record: Object.assign({ id: targetId, timestamp: existingTimestamp }, clean)
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 刪除指定紀錄
 */
function deleteLoanRecord(recordId) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const targetId = String(recordId || '').trim();
    if (!targetId) throw new Error('缺少紀錄編號 / Missing record ID.');

    const sheet = setupSheet_();
    const lastRow = sheet.getLastRow();
    if (lastRow <= 1) throw new Error('找不到該筆紀錄 / Record not found.');

    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (let i = 0; i < ids.length; i++) {
      if (String(ids[i][0] || '').trim() === targetId) {
        sheet.deleteRow(i + 2);
        return { ok: true, id: targetId };
      }
    }

    throw new Error('找不到該筆紀錄 / Record not found.');
  } finally {
    lock.releaseLock();
  }
}
