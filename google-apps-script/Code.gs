/**
 * Google Apps Script Cloud Backend untuk BBM Armada (Vercel Web Version)
 * ----------------------------------------------------------------------
 * Menyimpan FOTO langsung ke Google Drive + DATA PENCATATAN ke Google Sheets
 * secara otomatis dan real-time untuk seluruh driver & admin.
 *
 * Cara Pasang (3 menit):
 * 1. Buka https://script.google.com -> klik "New Project"
 * 2. Hapus kode bawaan, tempel seluruh kode ini, lalu simpan (Ctrl/Cmd + S).
 * 3. (Opsional) Isi FOLDER_ID dengan ID Folder Google Drive tujuan foto.
 *    (Opsional) Isi SPREADSHEET_ID jika ingin memakai Google Sheet yang sudah ada;
 *    jika dikosongkan, script otomatis membuat Google Sheet bernama "Database_BBM_Armada".
 * 4. Klik "Deploy" -> "New deployment" -> pilih Type: "Web app"
 *    - Execute as: "Me"
 *    - Who has access: "Anyone"
 * 5. Salin Web App URL (https://script.google.com/macros/s/.../exec)
 *    lalu tempel di tab "Armada & Cloud" di aplikasi web Vercel Anda.
 */

var FOLDER_ID = "";       // Opsional: ID Folder Google Drive untuk foto struk
var SPREADSHEET_ID = "";  // Opsional: ID Google Spreadsheet (kosongkan = buat otomatis)

var SHEET_LOGS = "Pengisian_BBM";
var SHEET_VEHICLES = "Master_Armada";

function _jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function _getSpreadsheet() {
  if (SPREADSHEET_ID) {
    return SpreadsheetApp.openById(SPREADSHEET_ID);
  }
  var props = PropertiesService.getScriptProperties();
  var savedId = props.getProperty("AUTO_SPREADSHEET_ID");
  if (savedId) {
    try {
      return SpreadsheetApp.openById(savedId);
    } catch (e) {}
  }
  var ss = SpreadsheetApp.create("Database_BBM_Armada");
  props.setProperty("AUTO_SPREADSHEET_ID", ss.getId());
  return ss;
}

function _ensureSheets() {
  var ss = _getSpreadsheet();

  var logsSheet = ss.getSheetByName(SHEET_LOGS);
  if (!logsSheet) {
    logsSheet = ss.insertSheet(SHEET_LOGS);
    logsSheet.appendRow([
      "id", "filled_at", "filled_date", "nopol", "driver_name",
      "odometer_km", "prev_km", "distance_km", "fuel_type",
      "liters", "total_cost", "km_per_liter", "spbu_location",
      "notes", "photo_storage", "photo_drive_id", "photo_url", "created_at"
    ]);
    logsSheet.setFrozenRows(1);
  }

  var vehSheet = ss.getSheetByName(SHEET_VEHICLES);
  if (!vehSheet) {
    vehSheet = ss.insertSheet(SHEET_VEHICLES);
    vehSheet.appendRow([
      "nopol", "nama_kendaraan", "jenis_kendaraan", "jenis_bbm_default", "created_at"
    ]);
    vehSheet.setFrozenRows(1);
  }

  return { ss: ss, logsSheet: logsSheet, vehSheet: vehSheet };
}

function _normalizeNopol(nopol) {
  return String(nopol || "").trim().toUpperCase().replace(/\s+/g, " ");
}

function _readLogs(logsSheet) {
  var values = logsSheet.getDataRange().getValues();
  if (values.length <= 1) return [];
  var headers = values[0];
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    if (!r[0] && !r[3]) continue;
    var obj = {};
    for (var j = 0; j < headers.length; j++) {
      obj[headers[j]] = r[j];
    }
    obj.id = Number(obj.id);
    obj.odometer_km = Number(obj.odometer_km || 0);
    obj.prev_km = obj.prev_km === "" || obj.prev_km === null ? null : Number(obj.prev_km);
    obj.distance_km = obj.distance_km === "" || obj.distance_km === null ? null : Number(obj.distance_km);
    obj.liters = Number(obj.liters || 0);
    obj.total_cost = Number(obj.total_cost || 0);
    obj.km_per_liter = obj.km_per_liter === "" || obj.km_per_liter === null ? null : Number(obj.km_per_liter);
    rows.push(obj);
  }
  return rows;
}

function _readVehicles(vehSheet) {
  var values = vehSheet.getDataRange().getValues();
  if (values.length <= 1) return [];
  var headers = values[0];
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    if (!r[0]) continue;
    var obj = {};
    for (var j = 0; j < headers.length; j++) {
      obj[headers[j]] = r[j];
    }
    rows.push(obj);
  }
  return rows;
}

function doGet(e) {
  try {
    var action = (e && e.parameter && e.parameter.action) ? e.parameter.action : "ping";
    var ctx = _ensureSheets();

    if (action === "list") {
      return _jsonOut({
        ok: true,
        spreadsheetUrl: ctx.ss.getUrl(),
        logs: _readLogs(ctx.logsSheet),
        vehicles: _readVehicles(ctx.vehSheet)
      });
    }

    return _jsonOut({
      ok: true,
      message: "Cloud Backend BBM Armada (Google Drive + Sheets) aktif!",
      spreadsheetUrl: ctx.ss.getUrl()
    });
  } catch (err) {
    return _jsonOut({ ok: false, error: err.toString() });
  }
}

function _uploadPhotoToDrive(photoData, mimeTypeHint, nopol, folderId) {
  var now = new Date();
  var tz = Session.getScriptTimeZone() || "Asia/Jakarta";
  var b64 = photoData;
  var mimeType = mimeTypeHint || "image/jpeg";
  if (b64.indexOf("data:") === 0) {
    var parts = b64.split(",");
    var header = parts[0];
    b64 = parts[1];
    var m = header.match(/data:([^;]+);/);
    if (m) mimeType = m[1];
  }
  var ext = mimeType.indexOf("png") !== -1 ? ".png" : ".jpg";
  var filename = "BBM_" + nopol.replace(/[^A-Z0-9]+/g, "_") + "_" +
    Utilities.formatDate(now, tz, "yyyyMMdd_HHmmss") + ext;
  var bytes = Utilities.base64Decode(b64);
  var blob = Utilities.newBlob(bytes, mimeType, filename);

  var targetFolderId = folderId || FOLDER_ID;
  var file = targetFolderId
    ? DriveApp.getFolderById(targetFolderId).createFile(blob)
    : DriveApp.createFile(blob);

  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return {
    photoStorage: "gdrive",
    photoDriveId: file.getId(),
    photoUrl: file.getUrl()
  };
}

function _recomputeSheetDistances(logsSheet, targetNopol) {
  var normTarget = _normalizeNopol(targetNopol);
  if (!normTarget) return;
  var values = logsSheet.getDataRange().getValues();
  if (values.length <= 1) return;

  var matching = [];
  for (var i = 1; i < values.length; i++) {
    if (_normalizeNopol(values[i][3]) === normTarget) {
      matching.push({
        rowNum: i + 1,
        id: Number(values[i][0]),
        filledAt: String(values[i][1] || ""),
        km: Number(values[i][5] || 0),
        liters: Number(values[i][9] || 0)
      });
    }
  }
  matching.sort(function (a, b) {
    if (a.filledAt < b.filledAt) return -1;
    if (a.filledAt > b.filledAt) return 1;
    return a.id - b.id;
  });

  var prevKm = null;
  for (var j = 0; j < matching.length; j++) {
    var item = matching[j];
    var distanceKm = (prevKm !== null && item.km >= prevKm)
      ? Math.round((item.km - prevKm) * 100) / 100
      : null;
    var kmPerLiter = (distanceKm !== null && distanceKm > 0 && item.liters > 0)
      ? Math.round((distanceKm / item.liters) * 100) / 100
      : null;
    logsSheet.getRange(item.rowNum, 7, 1, 2).setValues([[
      prevKm === null ? "" : prevKm,
      distanceKm === null ? "" : distanceKm
    ]]);
    logsSheet.getRange(item.rowNum, 12).setValue(kmPerLiter === null ? "" : kmPerLiter);
    prevKm = item.km;
  }
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    var payload = JSON.parse(e.postData.contents);
    var action = payload.action || "add_log";
    var ctx = _ensureSheets();

    if (action === "add_log") {
      var nopol = _normalizeNopol(payload.nopol);
      if (!nopol) throw new Error("Nopol kendaraan wajib diisi.");

      var km = Number(payload.odometer_km);
      var liters = Number(payload.liters || 0);
      var totalCost = Number(payload.total_cost || 0);

      // Tanggal pengisian dibuat otomatis sesuai waktu server saat ini
      var now = new Date();
      var tz = Session.getScriptTimeZone() || "Asia/Jakarta";
      var filledAt = Utilities.formatDate(now, tz, "yyyy-MM-dd'T'HH:mm:ss");
      var filledDate = filledAt.substring(0, 10);

      // Upload foto ke Google Drive
      var photoDriveId = "";
      var photoUrl = "";
      var photoStorage = "local";

      if (payload.photo_data) {
        var uploaded = _uploadPhotoToDrive(payload.photo_data, payload.mimeType, nopol, payload.folderId);
        photoDriveId = uploaded.photoDriveId;
        photoUrl = uploaded.photoUrl;
        photoStorage = uploaded.photoStorage;
      }

      // Hitung KM sebelumnya untuk nopol ini
      var existingLogs = _readLogs(ctx.logsSheet);
      var prevKm = null;
      var maxId = 0;
      for (var i = 0; i < existingLogs.length; i++) {
        if (existingLogs[i].id > maxId) maxId = existingLogs[i].id;
        if (_normalizeNopol(existingLogs[i].nopol) === nopol) {
          if (prevKm === null || existingLogs[i].odometer_km > prevKm) {
            prevKm = existingLogs[i].odometer_km;
          }
        }
      }

      var distanceKm = (prevKm !== null && km >= prevKm) ? Math.round((km - prevKm) * 100) / 100 : null;
      var kmPerLiter = (distanceKm !== null && distanceKm > 0 && liters > 0)
        ? Math.round((distanceKm / liters) * 100) / 100
        : null;
      var newId = maxId + 1;

      ctx.logsSheet.appendRow([
        newId,
        filledAt,
        filledDate,
        nopol,
        String(payload.driver_name || "").trim(),
        km,
        prevKm === null ? "" : prevKm,
        distanceKm === null ? "" : distanceKm,
        String(payload.fuel_type || "Solar").trim(),
        liters,
        totalCost,
        kmPerLiter === null ? "" : kmPerLiter,
        String(payload.spbu_location || "").trim(),
        String(payload.notes || "").trim(),
        photoStorage,
        photoDriveId,
        photoUrl,
        filledAt
      ]);

      // Pastikan nopol masuk Master_Armada
      var vehicles = _readVehicles(ctx.vehSheet);
      var foundVeh = vehicles.some(function(v) { return _normalizeNopol(v.nopol) === nopol; });
      if (!foundVeh) {
        ctx.vehSheet.appendRow([nopol, "", "", String(payload.fuel_type || "Solar"), filledAt]);
      }

      return _jsonOut({
        ok: true,
        log: {
          id: newId,
          filled_at: filledAt,
          filled_date: filledDate,
          nopol: nopol,
          driver_name: String(payload.driver_name || "").trim(),
          odometer_km: km,
          prev_km: prevKm,
          distance_km: distanceKm,
          fuel_type: String(payload.fuel_type || "Solar").trim(),
          liters: liters,
          total_cost: totalCost,
          km_per_liter: kmPerLiter,
          spbu_location: String(payload.spbu_location || "").trim(),
          notes: String(payload.notes || "").trim(),
          photo_storage: photoStorage,
          photo_drive_id: photoDriveId,
          photo_url: photoUrl
        }
      });
    }

    if (action === "update_log") {
      var editId = Number(payload.id);
      var updNopol = _normalizeNopol(payload.nopol);
      if (!editId) throw new Error("ID data tidak valid.");
      if (!updNopol) throw new Error("Nopol kendaraan wajib diisi.");

      var updKm = Number(payload.odometer_km);
      var updLiters = Number(payload.liters || 0);
      var updCost = Number(payload.total_cost || 0);
      var updFuel = String(payload.fuel_type || "Solar").trim();
      var updDriver = String(payload.driver_name || "").trim();
      var updSpbu = String(payload.spbu_location || "").trim();
      var updNotes = String(payload.notes || "").trim();

      var allRows = ctx.logsSheet.getDataRange().getValues();
      for (var ur = 1; ur < allRows.length; ur++) {
        if (Number(allRows[ur][0]) === editId) {
          var rowNum = ur + 1;
          var oldNopol = _normalizeNopol(allRows[ur][3]);
          var keepStorage = allRows[ur][14] || "local";
          var keepDriveId = allRows[ur][15] || "";
          var keepPhotoUrl = allRows[ur][16] || "";

          if (payload.photo_data) {
            var newPhoto = _uploadPhotoToDrive(payload.photo_data, payload.mimeType, updNopol, payload.folderId);
            keepStorage = newPhoto.photoStorage;
            keepDriveId = newPhoto.photoDriveId;
            keepPhotoUrl = newPhoto.photoUrl;
          }

          ctx.logsSheet.getRange(rowNum, 4, 1, 3).setValues([[updNopol, updDriver, updKm]]);
          ctx.logsSheet.getRange(rowNum, 9, 1, 3).setValues([[updFuel, updLiters, updCost]]);
          ctx.logsSheet.getRange(rowNum, 13, 1, 5).setValues([[
            updSpbu, updNotes, keepStorage, keepDriveId, keepPhotoUrl
          ]]);

          var curVehs = _readVehicles(ctx.vehSheet);
          if (!curVehs.some(function(v) { return _normalizeNopol(v.nopol) === updNopol; })) {
            ctx.vehSheet.appendRow([updNopol, "", "", updFuel, String(allRows[ur][1] || "")]);
          }

          _recomputeSheetDistances(ctx.logsSheet, oldNopol);
          if (updNopol !== oldNopol) {
            _recomputeSheetDistances(ctx.logsSheet, updNopol);
          }

          return _jsonOut({ ok: true });
        }
      }
      return _jsonOut({ ok: false, error: "Data tidak ditemukan." });
    }

    if (action === "delete_log") {
      var targetId = Number(payload.id);
      var values = ctx.logsSheet.getDataRange().getValues();
      for (var r = values.length - 1; r >= 1; r--) {
        if (Number(values[r][0]) === targetId) {
          var delRowNopol = _normalizeNopol(values[r][3]);
          ctx.logsSheet.deleteRow(r + 1);
          _recomputeSheetDistances(ctx.logsSheet, delRowNopol);
          return _jsonOut({ ok: true });
        }
      }
      return _jsonOut({ ok: false, error: "Data tidak ditemukan." });
    }

    if (action === "upsert_vehicle") {
      var vNopol = _normalizeNopol(payload.nopol);
      if (!vNopol) throw new Error("Nopol wajib diisi.");
      var vRows = ctx.vehSheet.getDataRange().getValues();
      var nowStr = new Date().toISOString().substring(0, 19);
      for (var vr = 1; vr < vRows.length; vr++) {
        if (_normalizeNopol(vRows[vr][0]) === vNopol) {
          ctx.vehSheet.getRange(vr + 1, 2, 1, 3).setValues([[
            String(payload.nama_kendaraan || vRows[vr][1] || ""),
            String(payload.jenis_kendaraan || vRows[vr][2] || ""),
            String(payload.jenis_bbm_default || vRows[vr][3] || "Solar")
          ]]);
          return _jsonOut({ ok: true });
        }
      }
      ctx.vehSheet.appendRow([
        vNopol,
        String(payload.nama_kendaraan || ""),
        String(payload.jenis_kendaraan || ""),
        String(payload.jenis_bbm_default || "Solar"),
        nowStr
      ]);
      return _jsonOut({ ok: true });
    }

    if (action === "delete_vehicle") {
      var delNopol = _normalizeNopol(payload.nopol);
      var allV = ctx.vehSheet.getDataRange().getValues();
      for (var dv = allV.length - 1; dv >= 1; dv--) {
        if (_normalizeNopol(allV[dv][0]) === delNopol) {
          ctx.vehSheet.deleteRow(dv + 1);
          return _jsonOut({ ok: true });
        }
      }
      return _jsonOut({ ok: false, error: "Armada tidak ditemukan." });
    }

    return _jsonOut({ ok: false, error: "Action tidak dikenal: " + action });
  } catch (err) {
    return _jsonOut({ ok: false, error: err.toString() });
  } finally {
    lock.releaseLock();
  }
}
