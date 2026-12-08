(function () {
  "use strict";

  var SETTINGS_KEY = "bbm_armada_settings_v1";
  var VEHICLES_KEY = "bbm_armada_vehicles_v1";
  var LOGS_KEY = "bbm_armada_logs_v1";
  var ADMIN_SESSION_KEY = "bbm_armada_admin_unlocked_v1";
  var ADMIN_PASS = "Rhesky11";
  var DB_NAME = "bbm_armada_idb";
  var STORE_PHOTOS = "photos";

  var APPS_SCRIPT_SNIPPET = [
    'var FOLDER_ID = ""; // Opsional: ID Folder Google Drive',
    'var SPREADSHEET_ID = ""; // Kosongkan = buat Google Sheet otomatis',
    'var SHEET_LOGS = "Pengisian_BBM";',
    'var SHEET_VEHICLES = "Master_Armada";',
    "",
    "/* Salin file lengkap dari google-apps-script/Code.gs di repositori proyek */",
  ].join("\n");

  var state = {
    settings: {
      companyName: "Armada Logistik",
      mode: "local",
      scriptUrl: "",
      folderId: "",
    },
    vehicles: [],
    logs: [],
    lastKmForNopol: null,
    selectedPhotoData: "",
    selectedPhotoName: "",
    editPhotoData: "",
    editPhotoName: "",
    adminUnlocked: false,
    pendingAdminTab: "",
  };

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function normalizeNopol(nopol) {
    return String(nopol || "").trim().toUpperCase().replace(/\s+/g, " ");
  }

  function formatIDR(val) {
    return "Rp " + Math.round(Number(val || 0)).toLocaleString("id-ID");
  }

  function formatNum(val, dec) {
    if (val === null || val === undefined || val === "") return "-";
    return Number(val).toLocaleString("id-ID", {
      minimumFractionDigits: dec || 0,
      maximumFractionDigits: dec || 0,
    });
  }

  function formatGroupedDigits(raw) {
    var digits = String(raw === null || raw === undefined ? "" : raw).replace(/\D+/g, "");
    if (!digits) return "";
    // Remove leading zeros except single "0"
    digits = digits.replace(/^0+(?=\d)/, "");
    return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  }

  function formatGroupedIntValue(val) {
    if (val === null || val === undefined || val === "") return "";
    var num = Math.round(Number(val));
    if (!Number.isFinite(num) || num < 0) return "";
    return formatGroupedDigits(String(num));
  }

  function parseGroupedInt(val) {
    var digits = String(val === null || val === undefined ? "" : val).replace(/\D+/g, "");
    if (!digits) return NaN;
    return Number(digits);
  }

  function bindGroupedIntegerInput(el, onChange) {
    if (!el) return;
    el.addEventListener("keydown", function (e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "." || e.key === ",") {
        e.preventDefault();
        return;
      }
      if (e.key && e.key.length === 1 && !/^[0-9]$/.test(e.key)) {
        e.preventDefault();
      }
    });

    el.addEventListener("beforeinput", function (e) {
      if (e.inputType === "insertText" && e.data && /[^0-9]/.test(e.data)) {
        e.preventDefault();
      }
    });

    el.addEventListener("input", function () {
      var raw = el.value;
      var selStart = el.selectionStart !== null ? el.selectionStart : raw.length;
      var digitsBefore = raw.slice(0, selStart).replace(/\D+/g, "").length;
      var formatted = formatGroupedDigits(raw);
      el.value = formatted;

      if (document.activeElement === el && el.setSelectionRange) {
        var newPos = 0;
        var seen = 0;
        while (newPos < formatted.length && seen < digitsBefore) {
          if (/\d/.test(formatted.charAt(newPos))) seen++;
          newPos++;
        }
        el.setSelectionRange(newPos, newPos);
      }
      if (typeof onChange === "function") onChange();
    });
  }

  function formatDateTimeID(iso) {
    if (!iso) return "-";
    var d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).replace("T", " ");
    return d.toLocaleString("id-ID", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  var toastTimer = null;
  function showToast(msg, type) {
    var el = $("toast");
    el.textContent = msg;
    el.className = "toast " + (type || "success");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.add("hidden");
    }, 4200);
  }

  /* IndexedDB for local photo blobs so localStorage stays lightweight */
  function openIdb() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) {
        reject(new Error("IndexedDB tidak didukung"));
        return;
      }
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(STORE_PHOTOS)) {
          db.createObjectStore(STORE_PHOTOS);
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function savePhotoIdb(key, dataUrl) {
    return openIdb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE_PHOTOS, "readwrite");
        tx.objectStore(STORE_PHOTOS).put(dataUrl, key);
        tx.oncomplete = function () { resolve(key); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  function getPhotoIdb(key) {
    return openIdb().then(function (db) {
      return new Promise(function (resolve) {
        var tx = db.transaction(STORE_PHOTOS, "readonly");
        var req = tx.objectStore(STORE_PHOTOS).get(key);
        req.onsuccess = function () { resolve(req.result || ""); };
        req.onerror = function () { resolve(""); };
      });
    });
  }

  function loadLocalSettings() {
    try {
      var saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
      state.settings = Object.assign(state.settings, saved);
    } catch (e) {}

    // Support URL param auto-config: ?api=https://script.google.com/...&company=...
    var params = new URLSearchParams(window.location.search);
    var apiParam = params.get("api");
    var companyParam = params.get("company");
    if (apiParam) {
      state.settings.mode = "cloud";
      state.settings.scriptUrl = apiParam.trim();
      if (companyParam) state.settings.companyName = companyParam.trim();
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
    }
  }

  function saveLocalSettings() {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
  }

  function recomputeDistances(logs) {
    var sorted = logs.slice().sort(function (a, b) {
      if (a.filled_at < b.filled_at) return -1;
      if (a.filled_at > b.filled_at) return 1;
      return (a.id || 0) - (b.id || 0);
    });
    var prevByNopol = {};
    for (var i = 0; i < sorted.length; i++) {
      var l = sorted[i];
      var nopol = normalizeNopol(l.nopol);
      l.nopol = nopol;
      var km = Number(l.odometer_km || 0);
      var liters = Number(l.liters || 0);
      var prev = prevByNopol[nopol] !== undefined ? prevByNopol[nopol] : null;
      l.prev_km = prev;
      if (prev !== null && km >= prev) {
        l.distance_km = Math.round((km - prev) * 100) / 100;
        l.km_per_liter = l.distance_km > 0 && liters > 0
          ? Math.round((l.distance_km / liters) * 100) / 100
          : null;
      } else {
        l.distance_km = null;
        l.km_per_liter = null;
      }
      prevByNopol[nopol] = km;
    }
    return sorted;
  }

  function readLocalData() {
    try {
      state.vehicles = JSON.parse(localStorage.getItem(VEHICLES_KEY) || "[]");
      state.logs = recomputeDistances(JSON.parse(localStorage.getItem(LOGS_KEY) || "[]"));
    } catch (e) {
      state.vehicles = [];
      state.logs = [];
    }
  }

  function writeLocalData() {
    localStorage.setItem(VEHICLES_KEY, JSON.stringify(state.vehicles));
    localStorage.setItem(LOGS_KEY, JSON.stringify(state.logs));
  }

  var fullAppsScriptCode = APPS_SCRIPT_SNIPPET;

  async function loadAppsScriptCode() {
    try {
      var res = await fetch("/Code.gs");
      if (res.ok) {
        fullAppsScriptCode = await res.text();
        if ($("codePreview")) $("codePreview").textContent = fullAppsScriptCode;
      }
    } catch (e) {}
  }
  async function cloudGet(action) {
    var baseUrl = state.settings.scriptUrl.trim();
    var sep = baseUrl.indexOf("?") === -1 ? "?" : "&";
    var res = await fetch(baseUrl + sep + "action=" + encodeURIComponent(action));
    var data = await res.json();
    if (!data.ok) throw new Error(data.error || "Gagal terhubung ke Google Apps Script");
    return data;
  }

  async function cloudPost(payload) {
    var baseUrl = state.settings.scriptUrl.trim();
    // text/plain avoids CORS preflight OPTIONS on Google Apps Script
    var res = await fetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
    });
    var data = await res.json();
    if (!data.ok) throw new Error(data.error || "Request Google Apps Script gagal");
    return data;
  }

  async function syncData(showFeedback) {
    if (state.settings.mode === "cloud" && state.settings.scriptUrl) {
      try {
        var res = await cloudGet("list");
        state.logs = recomputeDistances(res.logs || []);
        state.vehicles = res.vehicles || [];
        if (showFeedback) showToast("Data berhasil disinkronkan dari Google Sheets!");
      } catch (err) {
        showToast("Gagal sinkron cloud: " + err.message, "warn");
        readLocalData();
      }
    } else {
      readLocalData();
    }
    renderAll();
  }

  function computeRecapFromLogs(logs, vehicles, filters) {
    var filtered = logs.filter(function (l) {
      if (filters.nopol && normalizeNopol(l.nopol) !== normalizeNopol(filters.nopol)) return false;
      if (filters.startDate && l.filled_date < filters.startDate) return false;
      if (filters.endDate && l.filled_date > filters.endDate) return false;
      if (filters.fuelType && l.fuel_type !== filters.fuelType) return false;
      if (filters.search) {
        var hay = [l.nopol, l.driver_name, l.spbu_location, l.notes].join(" ").toLowerCase();
        if (hay.indexOf(filters.search.toLowerCase()) === -1) return false;
      }
      return true;
    });

    filtered.sort(function (a, b) {
      if (a.filled_at > b.filled_at) return -1;
      if (a.filled_at < b.filled_at) return 1;
      return (b.id || 0) - (a.id || 0);
    });

    var vehMap = {};
    vehicles.forEach(function (v) { vehMap[normalizeNopol(v.nopol)] = v; });

    var totalLiters = 0;
    var totalCost = 0;
    var totalDistance = 0;
    var litersEff = 0;
    var perVehMap = {};
    var dailyMap = {};

    filtered.forEach(function (l) {
      var liters = Number(l.liters || 0);
      var cost = Number(l.total_cost || 0);
      var km = Number(l.odometer_km || 0);
      var dist = l.distance_km !== null && l.distance_km !== undefined ? Number(l.distance_km) : 0;

      totalLiters += liters;
      totalCost += cost;
      totalDistance += dist;
      if (dist > 0) litersEff += liters;

      var nopol = normalizeNopol(l.nopol);
      if (!perVehMap[nopol]) {
        var meta = vehMap[nopol] || {};
        perVehMap[nopol] = {
          nopol: nopol,
          nama_kendaraan: meta.nama_kendaraan || "",
          jenis_kendaraan: meta.jenis_kendaraan || "",
          total_fills: 0,
          min_km: km,
          max_km: km,
          total_distance_km: 0,
          total_liters: 0,
          total_cost: 0,
          _eff_liters: 0,
          last_filled_at: l.filled_at,
        };
      }
      var pv = perVehMap[nopol];
      pv.total_fills += 1;
      if (km < pv.min_km) pv.min_km = km;
      if (km > pv.max_km) pv.max_km = km;
      pv.total_distance_km += dist;
      pv.total_liters += liters;
      pv.total_cost += cost;
      if (dist > 0) pv._eff_liters += liters;
      if (l.filled_at > pv.last_filled_at) pv.last_filled_at = l.filled_at;

      var dKey = l.filled_date;
      if (!dailyMap[dKey]) dailyMap[dKey] = { filled_date: dKey, total_cost: 0, total_liters: 0 };
      dailyMap[dKey].total_cost += cost;
      dailyMap[dKey].total_liters += liters;
    });

    var perVehicle = Object.values(perVehMap).map(function (pv) {
      pv.avg_km_per_liter = pv._eff_liters > 0
        ? Math.round((pv.total_distance_km / pv._eff_liters) * 100) / 100
        : null;
      return pv;
    }).sort(function (a, b) { return b.total_cost - a.total_cost; });

    var dailyTrend = Object.values(dailyMap).sort(function (a, b) {
      return a.filled_date < b.filled_date ? -1 : 1;
    });

    return {
      logs: filtered,
      per_vehicle: perVehicle,
      daily_trend: dailyTrend,
      summary: {
        total_fills: filtered.length,
        total_vehicles: perVehicle.length,
        total_liters: Math.round(totalLiters * 100) / 100,
        total_cost: Math.round(totalCost),
        total_distance_km: Math.round(totalDistance * 100) / 100,
        avg_km_per_liter: litersEff > 0 ? Math.round((totalDistance / litersEff) * 100) / 100 : null,
        avg_cost_per_liter: totalLiters > 0 ? Math.round(totalCost / totalLiters) : 0,
      },
    };
  }

  /* UI Updates */
  function updateLiveClock() {
    var now = new Date();
    var dateStr = now.toLocaleDateString("id-ID", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
    var timeStr = now.toLocaleTimeString("id-ID", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    $("liveAutoDate").textContent = dateStr + " • " + timeStr;
  }

  function updateModeIndicators() {
    var isCloud = state.settings.mode === "cloud" && Boolean(state.settings.scriptUrl);
    $("brandCompanyName").textContent = state.settings.companyName
      ? "BBM — " + state.settings.companyName
      : "BBM Armada";
    $("driveModeBadge").textContent = isCloud ? "Cloud Drive + Sheets Aktif" : "Mode Browser Lokal";
    $("driveModeBadge").className = "status-pill " + (isCloud ? "status-gdrive" : "status-local");
    $("photoDestText").textContent = isCloud ? "Google Drive" : "Penyimpanan Browser Lokal";
    $("btnRefreshCloud").classList.toggle("hidden", !isCloud);
    $("btnCopyDriverLink").classList.toggle("hidden", !isCloud);
    $("btnLockAdmin").classList.toggle("hidden", !state.adminUnlocked);
    document.querySelectorAll(".tab-lock").forEach(function (el) {
      el.textContent = state.adminUnlocked ? "🔓" : "🔒";
    });
  }

  function activateTab(tab) {
    if ((tab === "recap" || tab === "settings") && !state.adminUnlocked) {
      state.pendingAdminTab = tab;
      openAdminAuthModal();
      return;
    }
    document.querySelectorAll(".nav-tab").forEach(function (b) {
      b.classList.toggle("active", b.dataset.tab === tab);
    });
    document.querySelectorAll(".tab-panel").forEach(function (p) {
      p.classList.toggle("active", p.id === "tab-" + tab);
    });
    if (tab === "recap") renderRecap();
    if (tab === "settings") {
      renderVehiclesUI();
      renderSettingsForm();
    }
  }

  function openAdminAuthModal() {
    $("adminPasswordInput").value = "";
    $("adminAuthError").classList.add("hidden");
    $("adminAuthModal").classList.remove("hidden");
    setTimeout(function () { $("adminPasswordInput").focus(); }, 30);
  }

  function closeAdminAuthModal() {
    $("adminAuthModal").classList.add("hidden");
    $("adminPasswordInput").value = "";
    $("adminAuthError").classList.add("hidden");
    state.pendingAdminTab = "";
  }

  function lockAdmin() {
    state.adminUnlocked = false;
    try { sessionStorage.removeItem(ADMIN_SESSION_KEY); } catch (e) {}
    updateModeIndicators();
    renderRecentLogs();
    $("recapVehicleBody").innerHTML = "";
    $("logsTableBody").innerHTML = "";
    $("vehiclesTableBody").innerHTML = "";
    activateTab("driver");
    showToast("Akses admin telah dikunci kembali.");
  }

  function getLastKmForNopol(nopol) {
    var norm = normalizeNopol(nopol);
    if (!norm) return null;
    var matching = state.logs.filter(function (l) { return normalizeNopol(l.nopol) === norm; });
    if (!matching.length) return null;
    matching.sort(function (a, b) { return a.filled_at > b.filled_at ? -1 : 1; });
    return matching[0];
  }

  function updateLastKmBox() {
    var nopol = normalizeNopol($("nopolInput").value);
    var box = $("lastKmInfo");
    if (!nopol) {
      state.lastKmForNopol = null;
      box.classList.add("hidden");
      updateDistancePreview();
      return;
    }
    var last = getLastKmForNopol(nopol);
    if (last) {
      state.lastKmForNopol = Number(last.odometer_km);
      box.className = "helper-box";
      box.innerHTML =
        "KM terakhir <strong>" + escapeHtml(nopol) + "</strong>: <strong>" +
        formatNum(last.odometer_km, 1) + " km</strong> (" + formatDateTimeID(last.filled_at) + ")";
      box.classList.remove("hidden");
    } else {
      state.lastKmForNopol = null;
      box.className = "helper-box";
      box.textContent = "Belum ada riwayat KM untuk " + nopol + ". Ini akan menjadi pencatatan KM awal.";
      box.classList.remove("hidden");
    }
    updateDistancePreview();
  }

  function updateDistancePreview() {
    var hint = $("distancePreview");
    var km = parseGroupedInt($("odometerInput").value);
    if (!Number.isFinite(km) || km < 0 || state.lastKmForNopol === null) {
      hint.textContent = "";
      hint.className = "field-hint";
      return;
    }
    var diff = km - state.lastKmForNopol;
    if (diff < 0) {
      hint.textContent = "Perhatian: KM (" + formatNum(km) + ") lebih kecil dari KM terakhir (" + formatNum(state.lastKmForNopol) + ").";
      hint.className = "field-hint warn";
    } else {
      hint.textContent = "Estimasi jarak tempuh: +" + formatNum(diff, 0) + " km sejak pengisian terakhir.";
      hint.className = "field-hint";
    }
  }

  function updatePricePerLiterHint() {
    var l = Number($("litersInput").value);
    var c = parseGroupedInt($("costInput").value);
    $("pricePerLiterHint").textContent = l > 0 && c > 0 ? "Estimasi: " + formatIDR(c / l) + "/liter" : "";
  }

  function renderVehiclesUI() {
    var datalist = $("nopolDatalist");
    var chips = $("quickNopolChips");
    var filterSel = $("filterNopol");
    var currentFilter = filterSel.value;

    datalist.innerHTML = "";
    chips.innerHTML = "";
    filterSel.innerHTML = '<option value="">Semua Armada</option>';

    state.vehicles.forEach(function (v) {
      var opt = document.createElement("option");
      opt.value = v.nopol;
      opt.label = v.nama_kendaraan ? v.nopol + " — " + v.nama_kendaraan : v.nopol;
      datalist.appendChild(opt);

      var fOpt = document.createElement("option");
      fOpt.value = v.nopol;
      fOpt.textContent = v.nama_kendaraan ? v.nopol + " (" + v.nama_kendaraan + ")" : v.nopol;
      filterSel.appendChild(fOpt);

      var chip = document.createElement("button");
      chip.type = "button";
      chip.className = "chip";
      chip.textContent = v.nopol;
      chip.addEventListener("click", function () {
        $("nopolInput").value = v.nopol;
        if (v.jenis_bbm_default) $("fuelTypeInput").value = v.jenis_bbm_default;
        updateLastKmBox();
      });
      chips.appendChild(chip);
    });
    if (currentFilter) filterSel.value = currentFilter;

    var tbody = $("vehiclesTableBody");
    if (!state.vehicles.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="empty-state">Belum ada master armada.</td></tr>';
      return;
    }
    tbody.innerHTML = state.vehicles.map(function (v) {
      var last = getLastKmForNopol(v.nopol);
      return (
        "<tr>" +
        "<td><strong>" + escapeHtml(v.nopol) + "</strong></td>" +
        "<td>" + escapeHtml(v.nama_kendaraan || "-") +
        (v.jenis_kendaraan ? ' <span class="muted small">(' + escapeHtml(v.jenis_kendaraan) + ")</span>" : "") + "</td>" +
        '<td><span class="badge badge-fuel">' + escapeHtml(v.jenis_bbm_default || "Solar") + "</span></td>" +
        '<td class="num">' + (last ? formatNum(last.odometer_km, 1) + " km" : "-") + "</td>" +
        '<td><button type="button" class="btn btn-sm btn-danger-outline" data-del-veh="' + escapeHtml(v.nopol) + '">Hapus</button></td>' +
        "</tr>"
      );
    }).join("");
  }

  function renderRecentLogs() {
    var recent = state.logs.slice().sort(function (a, b) {
      return a.filled_at > b.filled_at ? -1 : 1;
    }).slice(0, 5);
    var wrap = $("recentLogsList");
    if (!recent.length) {
      wrap.innerHTML = '<div class="empty-state small">Belum ada data pengisian BBM.</div>';
      return;
    }
    wrap.innerHTML = recent.map(function (l) {
      var badge = l.photo_storage === "gdrive"
        ? '<span class="badge badge-drive">Drive</span>'
        : (l.photo_url ? '<span class="badge badge-local">Lokal</span>' : "");
      return (
        '<div class="recent-item">' +
        "<div>" +
        '<div class="recent-nopol">' + escapeHtml(l.nopol) + " " + badge + "</div>" +
        '<div class="recent-meta">' + formatDateTimeID(l.filled_at) + " • KM " + formatNum(l.odometer_km, 0) + " • " + formatNum(l.liters, 2) + " L</div>" +
        "</div>" +
        '<div class="recent-right">' +
        '<div class="recent-cost">' + formatIDR(l.total_cost) + "</div>" +
        '<div class="action-btns" style="margin-top:4px">' +
        (state.adminUnlocked ? '<button type="button" class="btn btn-sm btn-outline" data-edit-log="' + l.id + '">Edit</button>' : "") +
        (l.photo_url ? '<button type="button" class="btn btn-sm btn-outline" data-view-photo="' + escapeHtml(l.photo_url) + '" data-view-title="' + escapeHtml(l.nopol) + '">Foto</button>' : "") +
        "</div>" +
        "</div>" +
        "</div>"
      );
    }).join("");
  }

  function getFilters() {
    return {
      startDate: $("filterStartDate").value,
      endDate: $("filterEndDate").value,
      nopol: $("filterNopol").value,
      fuelType: $("filterFuelType").value,
      search: $("filterSearch").value.trim(),
    };
  }

  function renderBarChart(containerId, items) {
    var el = $(containerId);
    if (!items.length) {
      el.innerHTML = '<div class="empty-state small">Belum ada data grafik.</div>';
      return;
    }
    var maxVal = Math.max.apply(null, items.map(function (i) { return i.value; }).concat([1]));
    el.innerHTML = items.map(function (item) {
      var pct = Math.max(4, Math.round((item.value / maxVal) * 100));
      return (
        '<div class="bar-row">' +
        '<div class="bar-label">' + escapeHtml(item.label) + "</div>" +
        '<div class="bar-track"><div class="bar-fill" style="width:' + pct + '%"></div></div>' +
        '<div class="bar-val">' + escapeHtml(item.display) + "</div>" +
        "</div>"
      );
    }).join("");
  }

  function renderRecap() {
    if (!state.adminUnlocked) return;
    var data = computeRecapFromLogs(state.logs, state.vehicles, getFilters());
    var s = data.summary;
    $("kpiFills").textContent = formatNum(s.total_fills);
    $("kpiVehiclesSub").textContent = formatNum(s.total_vehicles) + " armada tercatat";
    $("kpiLiters").textContent = formatNum(s.total_liters, 2) + " L";
    $("kpiAvgCostLiter").textContent = "Rata-rata " + formatIDR(s.avg_cost_per_liter) + "/L";
    $("kpiCost").textContent = formatIDR(s.total_cost);
    $("kpiDistance").textContent = formatNum(s.total_distance_km, 1) + " KM";
    $("kpiEfficiency").textContent = s.avg_km_per_liter !== null ? formatNum(s.avg_km_per_liter, 2) + " km/L" : "-";

    renderBarChart("chartByVehicle", data.per_vehicle.map(function (v) {
      return { label: v.nopol, value: v.total_liters, display: formatNum(v.total_liters, 1) + " L" };
    }));
    renderBarChart("chartDailyTrend", data.daily_trend.slice(-10).map(function (d) {
      return { label: d.filled_date, value: d.total_cost, display: formatIDR(d.total_cost) };
    }));

    var vBody = $("recapVehicleBody");
    if (!data.per_vehicle.length) {
      vBody.innerHTML = '<tr><td colspan="10" class="empty-state">Belum ada data rekap.</td></tr>';
    } else {
      vBody.innerHTML = data.per_vehicle.map(function (v) {
        return (
          '<tr class="clickable-row" data-pick-nopol="' + escapeHtml(v.nopol) + '">' +
          "<td><strong>" + escapeHtml(v.nopol) + "</strong></td>" +
          "<td>" + escapeHtml(v.nama_kendaraan || "-") +
          (v.jenis_kendaraan ? ' <span class="muted small">(' + escapeHtml(v.jenis_kendaraan) + ")</span>" : "") + "</td>" +
          '<td class="num">' + formatNum(v.total_fills) + "</td>" +
          '<td class="num">' + formatNum(v.min_km, 1) + "</td>" +
          '<td class="num">' + formatNum(v.max_km, 1) + "</td>" +
          '<td class="num">' + formatNum(v.total_distance_km, 1) + " km</td>" +
          '<td class="num"><strong>' + formatNum(v.total_liters, 2) + " L</strong></td>" +
          '<td class="num"><strong>' + formatIDR(v.total_cost) + "</strong></td>" +
          '<td class="num">' + (v.avg_km_per_liter !== null ? formatNum(v.avg_km_per_liter, 2) + " km/L" : "-") + "</td>" +
          "<td>" + formatDateTimeID(v.last_filled_at) + "</td>" +
          "</tr>"
        );
      }).join("");
    }

    $("logsCountSub").textContent = data.logs.length + " transaksi pengisian ditampilkan";
    var lBody = $("logsTableBody");
    if (!data.logs.length) {
      lBody.innerHTML = '<tr><td colspan="12" class="empty-state">Belum ada transaksi BBM. Klik "Muat Data Contoh" atau catat dari Input Driver.</td></tr>';
    } else {
      lBody.innerHTML = data.logs.map(function (l) {
        var photoCell = l.photo_url
          ? '<span class="badge ' + (l.photo_storage === "gdrive" ? "badge-drive" : "badge-local") + '">' +
            (l.photo_storage === "gdrive" ? "Google Drive" : "Lokal") + "</span> " +
            '<button type="button" class="btn btn-sm btn-outline" data-view-photo="' + escapeHtml(l.photo_url) + '" data-view-title="' + escapeHtml(l.nopol + " — " + formatDateTimeID(l.filled_at)) + '">Lihat</button>'
          : '<span class="muted small">Tanpa foto</span>';

        return (
          "<tr>" +
          "<td>" + formatDateTimeID(l.filled_at) + "</td>" +
          "<td><strong>" + escapeHtml(l.nopol) + "</strong></td>" +
          "<td>" + escapeHtml(l.driver_name || "-") + "</td>" +
          '<td class="num">' + formatNum(l.odometer_km, 1) + "</td>" +
          '<td class="num">' + (l.distance_km !== null ? "+" + formatNum(l.distance_km, 1) + " km" : "-") + "</td>" +
          '<td><span class="badge badge-fuel">' + escapeHtml(l.fuel_type) + "</span></td>" +
          '<td class="num">' + formatNum(l.liters, 2) + " L</td>" +
          '<td class="num">' + formatIDR(l.total_cost) + "</td>" +
          '<td class="num">' + (l.km_per_liter !== null ? formatNum(l.km_per_liter, 2) : "-") + "</td>" +
          "<td>" + escapeHtml(l.spbu_location || "-") + "</td>" +
          "<td>" + photoCell + "</td>" +
          '<td><div class="action-btns">' +
            '<button type="button" class="btn btn-sm btn-outline" data-edit-log="' + l.id + '">Edit</button>' +
            '<button type="button" class="btn btn-sm btn-danger-outline" data-del-log="' + l.id + '">Hapus</button>' +
          "</div></td>" +
          "</tr>"
        );
      }).join("");
    }
  }

  function renderSettingsForm() {
    if (!state.adminUnlocked) return;
    $("setCompanyName").value = state.settings.companyName || "";
    $("setMode").value = state.settings.mode || "local";
    $("setScriptUrl").value = state.settings.scriptUrl || "";
    $("setFolderId").value = state.settings.folderId || "";
    $("cloudFields").classList.toggle("hidden", $("setMode").value !== "cloud");
    $("codePreview").textContent = fullAppsScriptCode;
  }

  function renderAll() {
    updateModeIndicators();
    renderVehiclesUI();
    renderRecentLogs();
    renderRecap();
    renderSettingsForm();
  }

  /* Photo Compression */
  function compressImageFile(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onerror = function () { reject(new Error("Gagal membaca file gambar.")); };
      reader.onload = function () {
        var img = new Image();
        img.onerror = function () { reject(new Error("File bukan gambar valid.")); };
        img.onload = function () {
          var maxDim = 1400;
          var w = img.width;
          var h = img.height;
          if (w > maxDim || h > maxDim) {
            if (w > h) {
              h = Math.round((h * maxDim) / w);
              w = maxDim;
            } else {
              w = Math.round((w * maxDim) / h);
              h = maxDim;
            }
          }
          var canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          canvas.getContext("2d").drawImage(img, 0, 0, w, h);
          resolve({ dataUrl: canvas.toDataURL("image/jpeg", 0.82), width: w, height: h });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function clearPhoto() {
    state.selectedPhotoData = "";
    state.selectedPhotoName = "";
    $("photoCameraInput").value = "";
    $("photoGalleryInput").value = "";
    $("photoPreviewImg").src = "";
    $("photoPlaceholder").classList.remove("hidden");
    $("photoPreviewWrap").classList.add("hidden");
  }

  async function handlePhotoPick(file) {
    if (!file) return;
    try {
      var res = await compressImageFile(file);
      state.selectedPhotoData = res.dataUrl;
      state.selectedPhotoName = file.name || "foto_bbm.jpg";
      var kb = Math.round((res.dataUrl.length * 3) / 4 / 1024);
      $("photoPreviewImg").src = res.dataUrl;
      $("photoMetaText").textContent = state.selectedPhotoName + " (" + res.width + "x" + res.height + ", ~" + kb + " KB)";
      $("photoPlaceholder").classList.add("hidden");
      $("photoPreviewWrap").classList.remove("hidden");
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  /* Actions */
  async function handleFuelSubmit(e) {
    e.preventDefault();
    var nopol = normalizeNopol($("nopolInput").value);
    var km = parseGroupedInt($("odometerInput").value);
    var liters = Number($("litersInput").value);
    var cost = parseGroupedInt($("costInput").value);

    if (!nopol) return showToast("Nopol kendaraan wajib diisi.", "error");
    if (!Number.isFinite(km) || km < 0) {
      return showToast("KM saat pengisian wajib diisi dengan angka valid.", "error");
    }
    if (!liters || liters <= 0) return showToast("Jumlah liter wajib diisi.", "error");
    if (!Number.isFinite(cost) || cost <= 0) return showToast("Total biaya BBM wajib diisi.", "error");
    if (!state.selectedPhotoData) return showToast("Mohon sertakan foto struk / odometer.", "error");

    var btn = $("btnSubmitFuel");
    btn.disabled = true;
    btn.textContent = "Menyimpan...";

    try {
      if (state.settings.mode === "cloud" && state.settings.scriptUrl) {
        var res = await cloudPost({
          action: "add_log",
          folderId: state.settings.folderId,
          nopol: nopol,
          odometer_km: km,
          fuel_type: $("fuelTypeInput").value,
          liters: liters,
          total_cost: cost,
          driver_name: $("driverNameInput").value.trim(),
          spbu_location: $("spbuInput").value.trim(),
          notes: $("notesInput").value.trim(),
          photo_data: state.selectedPhotoData,
        });
        showToast("Berhasil! Foto tersimpan di Google Drive & data masuk Google Sheets.");
        await syncData(false);
      } else {
        var now = new Date();
        var tzOffsetMs = now.getTimezoneOffset() * 60000;
        var localIso = new Date(now.getTime() - tzOffsetMs).toISOString().slice(0, 19);
        var id = Date.now();
        var photoKey = "idb:" + id;
        await savePhotoIdb(photoKey, state.selectedPhotoData);

        state.logs.push({
          id: id,
          filled_at: localIso,
          filled_date: localIso.slice(0, 10),
          nopol: nopol,
          driver_name: $("driverNameInput").value.trim(),
          odometer_km: km,
          fuel_type: $("fuelTypeInput").value,
          liters: liters,
          total_cost: cost,
          spbu_location: $("spbuInput").value.trim(),
          notes: $("notesInput").value.trim(),
          photo_storage: "local",
          photo_drive_id: "",
          photo_url: photoKey,
        });
        state.logs = recomputeDistances(state.logs);
        if (!state.vehicles.some(function (v) { return normalizeNopol(v.nopol) === nopol; })) {
          state.vehicles.push({
            nopol: nopol,
            nama_kendaraan: "",
            jenis_kendaraan: "",
            jenis_bbm_default: $("fuelTypeInput").value,
          });
        }
        writeLocalData();
        showToast("Pengisian " + nopol + " tersimpan di browser lokal!");
        renderAll();
      }

      $("odometerInput").value = "";
      $("litersInput").value = "";
      $("costInput").value = "";
      $("notesInput").value = "";
      clearPhoto();
      updateLastKmBox();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Simpan Pencatatan BBM";
    }
  }

  function openEditModal(logId) {
    var item = state.logs.find(function (l) { return Number(l.id) === Number(logId); });
    if (!item) return showToast("Data pengisian tidak ditemukan.", "error");

    state.editPhotoData = "";
    state.editPhotoName = "";
    $("editPhotoInput").value = "";
    $("editLogId").value = item.id;
    $("editFilledAtText").textContent = formatDateTimeID(item.filled_at);
    $("editNopolInput").value = item.nopol || "";
    $("editKmInput").value = formatGroupedIntValue(item.odometer_km);
    $("editFuelTypeInput").value = item.fuel_type || "Solar";
    $("editLitersInput").value = item.liters !== undefined ? item.liters : "";
    $("editCostInput").value = formatGroupedIntValue(item.total_cost);
    $("editDriverInput").value = item.driver_name || "";
    $("editSpbuInput").value = item.spbu_location || "";
    $("editNotesInput").value = item.notes || "";
    $("editPhotoStatus").textContent = item.photo_url
      ? "Mempertahankan foto yang ada"
      : "Belum ada foto terlampir";
    $("editModal").classList.remove("hidden");
  }

  function closeEditModal() {
    $("editModal").classList.add("hidden");
    state.editPhotoData = "";
    state.editPhotoName = "";
    $("editPhotoInput").value = "";
  }

  async function handleEditSubmit(e) {
    e.preventDefault();
    var id = Number($("editLogId").value);
    var nopol = normalizeNopol($("editNopolInput").value);
    var km = parseGroupedInt($("editKmInput").value);
    var liters = Number($("editLitersInput").value);
    var cost = parseGroupedInt($("editCostInput").value);

    if (!nopol) return showToast("Nopol kendaraan wajib diisi.", "error");
    if (!Number.isFinite(km) || km < 0) {
      return showToast("KM saat pengisian wajib diisi dengan angka valid.", "error");
    }
    if (!liters || liters <= 0) return showToast("Jumlah liter wajib diisi.", "error");
    if (!Number.isFinite(cost) || cost <= 0) return showToast("Total biaya BBM wajib diisi.", "error");

    var btn = $("btnSaveEditLog");
    btn.disabled = true;
    btn.textContent = "Menyimpan...";

    try {
      if (state.settings.mode === "cloud" && state.settings.scriptUrl) {
        var payload = {
          action: "update_log",
          id: id,
          folderId: state.settings.folderId,
          nopol: nopol,
          odometer_km: km,
          fuel_type: $("editFuelTypeInput").value,
          liters: liters,
          total_cost: cost,
          driver_name: $("editDriverInput").value.trim(),
          spbu_location: $("editSpbuInput").value.trim(),
          notes: $("editNotesInput").value.trim(),
        };
        if (state.editPhotoData) {
          payload.photo_data = state.editPhotoData;
        }
        await cloudPost(payload);
        showToast("Perubahan data " + nopol + " berhasil disimpan ke Cloud!");
        closeEditModal();
        await syncData(false);
      } else {
        var idx = state.logs.findIndex(function (l) { return Number(l.id) === id; });
        if (idx === -1) throw new Error("Data tidak ditemukan.");
        var existing = state.logs[idx];
        var nextPhotoUrl = existing.photo_url || "";
        var nextStorage = existing.photo_storage || "local";
        if (state.editPhotoData) {
          var photoKey = "idb:" + id + "_" + Date.now();
          await savePhotoIdb(photoKey, state.editPhotoData);
          nextPhotoUrl = photoKey;
          nextStorage = "local";
        }
        state.logs[idx] = Object.assign({}, existing, {
          nopol: nopol,
          odometer_km: km,
          fuel_type: $("editFuelTypeInput").value,
          liters: liters,
          total_cost: cost,
          driver_name: $("editDriverInput").value.trim(),
          spbu_location: $("editSpbuInput").value.trim(),
          notes: $("editNotesInput").value.trim(),
          photo_url: nextPhotoUrl,
          photo_storage: nextStorage,
        });
        state.logs = recomputeDistances(state.logs);
        if (!state.vehicles.some(function (v) { return normalizeNopol(v.nopol) === nopol; })) {
          state.vehicles.push({
            nopol: nopol,
            nama_kendaraan: "",
            jenis_kendaraan: "",
            jenis_bbm_default: $("editFuelTypeInput").value,
          });
        }
        writeLocalData();
        closeEditModal();
        renderAll();
        showToast("Perubahan data " + nopol + " berhasil disimpan!");
      }
      updateLastKmBox();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Simpan Perubahan";
    }
  }

  async function openPhotoModal(url, title) {
    $("photoModalTitle").textContent = title || "Bukti Foto Pengisian BBM";
    var imgSrc = url;
    var linkUrl = url;
    if (url.indexOf("idb:") === 0) {
      imgSrc = await getPhotoIdb(url);
      linkUrl = imgSrc || "#";
    } else {
      var m = url.match(/\/d\/([^/]+)/);
      if (m) imgSrc = "https://drive.google.com/thumbnail?id=" + m[1] + "&sz=w1000";
    }
    $("photoModalImg").src = imgSrc;
    $("photoModalDriveLink").href = linkUrl;
    $("photoModal").classList.remove("hidden");
  }

  function downloadExcel() {
    var filters = getFilters();
    var data = computeRecapFromLogs(state.logs, state.vehicles, filters);
    var parts = [];
    if (filters.startDate || filters.endDate) {
      parts.push("Tanggal " + (filters.startDate || "...") + " s/d " + (filters.endDate || "..."));
    }
    if (filters.nopol) parts.push("Nopol " + filters.nopol);
    if (filters.fuelType) parts.push("BBM " + filters.fuelType);

    var bytes = window.BBMXlsx.buildBBMXlsxBytes(data, {
      companyName: state.settings.companyName || "Armada Logistik",
      filterDesc: parts.length ? parts.join(" | ") : "Semua Periode & Semua Armada",
    });

    var blob = new Blob([bytes], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    var stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
    a.href = url;
    a.download = "Rekap_BBM_Armada_" + stamp + ".xlsx";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function loadDemoData() {
    if (state.logs.length > 0) {
      showToast("Data sudah ada. Hapus data dulu jika ingin muat ulang contoh.", "warn");
      return;
    }
    state.vehicles = [
      { nopol: "B 9124 TXZ", nama_kendaraan: "Truk Engkel #01", jenis_kendaraan: "Colt Diesel", jenis_bbm_default: "Solar" },
      { nopol: "B 9480 UYT", nama_kendaraan: "Wingbox #04", jenis_kendaraan: "Hino 500", jenis_bbm_default: "Dexlite" },
      { nopol: "D 8210 KLM", nama_kendaraan: "Blind Van #02", jenis_kendaraan: "Gran Max", jenis_bbm_default: "Pertalite" },
    ];
    state.logs = recomputeDistances([
      { id: 1, nopol: "B 9124 TXZ", driver_name: "Budi Santoso", filled_at: "2026-11-20T08:15:00", filled_date: "2026-11-20", odometer_km: 124500, liters: 35, fuel_type: "Solar", total_cost: 238000, spbu_location: "SPBU Bekasi", notes: "Simulasi", photo_storage: "local", photo_url: "" },
      { id: 2, nopol: "B 9124 TXZ", driver_name: "Budi Santoso", filled_at: "2026-11-24T14:30:00", filled_date: "2026-11-24", odometer_km: 124840, liters: 36, fuel_type: "Solar", total_cost: 244800, spbu_location: "SPBU Cikarang", notes: "Simulasi", photo_storage: "local", photo_url: "" },
      { id: 3, nopol: "B 9480 UYT", driver_name: "Agus Pratama", filled_at: "2026-11-21T11:20:00", filled_date: "2026-11-21", odometer_km: 88200, liters: 62, fuel_type: "Dexlite", total_cost: 837000, spbu_location: "SPBU Cakung", notes: "Simulasi", photo_storage: "local", photo_url: "" },
      { id: 4, nopol: "B 9480 UYT", driver_name: "Agus Pratama", filled_at: "2026-11-25T16:10:00", filled_date: "2026-11-25", odometer_km: 88665, liters: 58, fuel_type: "Dexlite", total_cost: 783000, spbu_location: "SPBU Karawang", notes: "Simulasi", photo_storage: "local", photo_url: "" },
      { id: 5, nopol: "D 8210 KLM", driver_name: "Rudi Hartono", filled_at: "2026-11-22T09:05:00", filled_date: "2026-11-22", odometer_km: 43120, liters: 28, fuel_type: "Pertalite", total_cost: 280000, spbu_location: "SPBU Pasteur", notes: "Simulasi", photo_storage: "local", photo_url: "" },
    ]);
    writeLocalData();
    renderAll();
    showToast("5 data contoh BBM berhasil dimuat!");
  }

  document.addEventListener("DOMContentLoaded", function () {
    loadLocalSettings();
    try {
      state.adminUnlocked = sessionStorage.getItem(ADMIN_SESSION_KEY) === "1";
    } catch (e) {
      state.adminUnlocked = false;
    }
    updateLiveClock();
    setInterval(updateLiveClock, 1000);

    document.querySelectorAll(".nav-tab").forEach(function (btn) {
      btn.addEventListener("click", function () {
        activateTab(btn.dataset.tab);
      });
    });

    $("btnGoRecap").addEventListener("click", function () {
      activateTab("recap");
    });

    $("btnLockAdmin").addEventListener("click", lockAdmin);

    $("adminAuthForm").addEventListener("submit", function (e) {
      e.preventDefault();
      var entered = $("adminPasswordInput").value;
      if (entered !== ADMIN_PASS) {
        $("adminAuthError").classList.remove("hidden");
        $("adminPasswordInput").select();
        return;
      }
      state.adminUnlocked = true;
      try { sessionStorage.setItem(ADMIN_SESSION_KEY, "1"); } catch (err) {}
      var nextTab = state.pendingAdminTab || "recap";
      closeAdminAuthModal();
      updateModeIndicators();
      renderRecentLogs();
      activateTab(nextTab);
      showToast("Akses admin dibuka.");
    });

    $("btnCloseAdminAuth").addEventListener("click", closeAdminAuthModal);
    $("btnCancelAdminAuth").addEventListener("click", closeAdminAuthModal);
    $("adminAuthBackdrop").addEventListener("click", closeAdminAuthModal);

    $("nopolInput").addEventListener("input", function (e) {
      e.target.value = e.target.value.toUpperCase();
      updateLastKmBox();
    });
    bindGroupedIntegerInput($("odometerInput"), updateDistancePreview);
    $("litersInput").addEventListener("input", updatePricePerLiterHint);
    bindGroupedIntegerInput($("costInput"), updatePricePerLiterHint);
    bindGroupedIntegerInput($("editKmInput"));
    bindGroupedIntegerInput($("editCostInput"));

    $("btnTakePhoto").addEventListener("click", function () { $("photoCameraInput").click(); });
    $("btnChoosePhoto").addEventListener("click", function () { $("photoGalleryInput").click(); });
    $("photoCameraInput").addEventListener("change", function (e) { handlePhotoPick(e.target.files[0]); });
    $("photoGalleryInput").addEventListener("change", function (e) { handlePhotoPick(e.target.files[0]); });
    $("btnRemovePhoto").addEventListener("click", clearPhoto);
    $("fuelForm").addEventListener("submit", handleFuelSubmit);

    ["filterStartDate", "filterEndDate", "filterNopol", "filterFuelType"].forEach(function (id) {
      $(id).addEventListener("change", renderRecap);
    });
    $("filterSearch").addEventListener("input", renderRecap);
    $("btnResetFilters").addEventListener("click", function () {
      $("filterStartDate").value = "";
      $("filterEndDate").value = "";
      $("filterNopol").value = "";
      $("filterFuelType").value = "";
      $("filterSearch").value = "";
      renderRecap();
    });

    $("btnDownloadExcel").addEventListener("click", downloadExcel);
    $("btnSeedDemo").addEventListener("click", loadDemoData);
    $("btnRefreshCloud").addEventListener("click", function () { syncData(true); });

    $("vehicleForm").addEventListener("submit", async function (e) {
      e.preventDefault();
      var nopol = normalizeNopol($("vehNopol").value);
      if (!nopol) return;
      var veh = {
        nopol: nopol,
        nama_kendaraan: $("vehName").value.trim(),
        jenis_kendaraan: $("vehType").value.trim(),
        jenis_bbm_default: $("vehFuel").value,
      };
      if (state.settings.mode === "cloud" && state.settings.scriptUrl) {
        try {
          await cloudPost(Object.assign({ action: "upsert_vehicle" }, veh));
          await syncData(false);
        } catch (err) {
          return showToast(err.message, "error");
        }
      } else {
        var idx = state.vehicles.findIndex(function (v) { return normalizeNopol(v.nopol) === nopol; });
        if (idx >= 0) state.vehicles[idx] = veh;
        else state.vehicles.push(veh);
        writeLocalData();
        renderAll();
      }
      $("vehNopol").value = "";
      $("vehName").value = "";
      $("vehType").value = "";
      showToast("Armada " + nopol + " disimpan.");
    });

    $("setMode").addEventListener("change", function () {
      $("cloudFields").classList.toggle("hidden", $("setMode").value !== "cloud");
    });

    $("settingsForm").addEventListener("submit", async function (e) {
      e.preventDefault();
      state.settings.companyName = $("setCompanyName").value.trim() || "Armada Logistik";
      state.settings.mode = $("setMode").value;
      state.settings.scriptUrl = $("setScriptUrl").value.trim();
      state.settings.folderId = $("setFolderId").value.trim();
      saveLocalSettings();
      showToast("Pengaturan disimpan!");
      await syncData(false);
    });

    $("btnTestCloud").addEventListener("click", async function () {
      var box = $("cloudTestResult");
      var mode = $("setMode").value;
      if (mode !== "cloud") {
        box.className = "helper-box success";
        box.textContent = "Mode Browser Lokal aktif (data & foto disimpan di browser perangkat ini).";
        box.classList.remove("hidden");
        return;
      }
      var url = $("setScriptUrl").value.trim();
      if (!url) {
        box.className = "helper-box error";
        box.textContent = "Masukkan Web App URL Google Apps Script terlebih dahulu.";
        box.classList.remove("hidden");
        return;
      }
      box.className = "helper-box";
      box.textContent = "Menguji koneksi ke Google Apps Script...";
      box.classList.remove("hidden");
      try {
        var sep = url.indexOf("?") === -1 ? "?" : "&";
        var res = await fetch(url + sep + "action=ping");
        var data = await res.json();
        box.className = "helper-box " + (data.ok ? "success" : "error");
        box.textContent = data.ok ? data.message : (data.error || "Koneksi gagal");
      } catch (err) {
        box.className = "helper-box error";
        box.textContent = "Gagal terhubung: " + err.message;
      }
    });

    $("btnCopyDriverLink").addEventListener("click", async function () {
      var u = new URL(window.location.href);
      u.search = "?api=" + encodeURIComponent(state.settings.scriptUrl) +
        "&company=" + encodeURIComponent(state.settings.companyName || "");
      try {
        await navigator.clipboard.writeText(u.toString());
        showToast("Link khusus driver disalin! Tinggal kirim ke WhatsApp driver.");
      } catch (e) {
        showToast("Link: " + u.toString(), "warn");
      }
    });

    $("btnCopyCode").addEventListener("click", async function () {
      try {
        await navigator.clipboard.writeText(fullAppsScriptCode);
        showToast("Kode lengkap Code.gs berhasil disalin!");
      } catch (e) {
        showToast("Gagal menyalin otomatis, silakan salin dari kotak kode.", "warn");
      }
    });

    document.body.addEventListener("click", async function (e) {
      var viewBtn = e.target.closest("[data-view-photo]");
      if (viewBtn) {
        openPhotoModal(viewBtn.dataset.viewPhoto, viewBtn.dataset.viewTitle);
        return;
      }
      var editLogBtn = e.target.closest("[data-edit-log]");
      if (editLogBtn) {
        if (!state.adminUnlocked) {
          openAdminAuthModal();
          return;
        }
        openEditModal(Number(editLogBtn.dataset.editLog));
        return;
      }
      var pickRow = e.target.closest("[data-pick-nopol]");
      if (pickRow) {
        $("filterNopol").value = pickRow.dataset.pickNopol;
        renderRecap();
        return;
      }
      var delLogBtn = e.target.closest("[data-del-log]");
      if (delLogBtn) {
        if (!state.adminUnlocked) {
          openAdminAuthModal();
          return;
        }
        var logId = Number(delLogBtn.dataset.delLog);
        if (!confirm("Hapus catatan pengisian ini?")) return;
        if (state.settings.mode === "cloud" && state.settings.scriptUrl) {
          await cloudPost({ action: "delete_log", id: logId });
          await syncData(false);
        } else {
          state.logs = recomputeDistances(state.logs.filter(function (l) { return l.id !== logId; }));
          writeLocalData();
          renderAll();
        }
        showToast("Catatan dihapus.");
        return;
      }
      var delVehBtn = e.target.closest("[data-del-veh]");
      if (delVehBtn) {
        if (!state.adminUnlocked) {
          openAdminAuthModal();
          return;
        }
        var nopol = delVehBtn.dataset.delVeh;
        if (!confirm("Hapus armada " + nopol + "?")) return;
        if (state.settings.mode === "cloud" && state.settings.scriptUrl) {
          await cloudPost({ action: "delete_vehicle", nopol: nopol });
          await syncData(false);
        } else {
          state.vehicles = state.vehicles.filter(function (v) { return normalizeNopol(v.nopol) !== normalizeNopol(nopol); });
          writeLocalData();
          renderAll();
        }
        showToast("Armada " + nopol + " dihapus.");
      }
    });

    $("btnClosePhotoModal").addEventListener("click", function () {
      $("photoModal").classList.add("hidden");
      $("photoModalImg").src = "";
    });
    $("photoModalBackdrop").addEventListener("click", function () {
      $("photoModal").classList.add("hidden");
      $("photoModalImg").src = "";
    });

    $("editNopolInput").addEventListener("input", function (e) {
      e.target.value = e.target.value.toUpperCase();
    });
    $("btnPickEditPhoto").addEventListener("click", function () {
      $("editPhotoInput").click();
    });
    $("editPhotoInput").addEventListener("change", async function (e) {
      var file = e.target.files[0];
      if (!file) return;
      try {
        var res = await compressImageFile(file);
        state.editPhotoData = res.dataUrl;
        state.editPhotoName = file.name || "foto_baru.jpg";
        var kb = Math.round((res.dataUrl.length * 3) / 4 / 1024);
        $("editPhotoStatus").textContent = "Foto baru siap: " + state.editPhotoName + " (~" + kb + " KB)";
      } catch (err) {
        showToast(err.message, "error");
      }
    });
    $("editLogForm").addEventListener("submit", handleEditSubmit);
    $("btnCloseEditModal").addEventListener("click", closeEditModal);
    $("btnCancelEditModal").addEventListener("click", closeEditModal);
    $("editModalBackdrop").addEventListener("click", closeEditModal);

    loadAppsScriptCode();
    syncData(false);
  });
})();
