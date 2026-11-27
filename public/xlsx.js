(function (root) {
  "use strict";

  function encodeUtf8(str) {
    if (typeof TextEncoder !== "undefined") {
      return new TextEncoder().encode(str);
    }
    var bytes = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) {
        bytes.push(c);
      } else if (c < 0x800) {
        bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        var c2 = str.charCodeAt(++i);
        var cp = 0x10000 + (((c & 0x3ff) << 10) | (c2 & 0x3ff));
        bytes.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f)
        );
      } else {
        bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }
    return new Uint8Array(bytes);
  }

  var crcTable = (function () {
    var tbl = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      tbl[n] = c >>> 0;
    }
    return tbl;
  })();

  function crc32(u8) {
    var crc = 0xffffffff;
    for (var i = 0; i < u8.length; i++) {
      crc = (crc >>> 8) ^ crcTable[(crc ^ u8[i]) & 0xff];
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function u16(v) {
    return [v & 0xff, (v >>> 8) & 0xff];
  }

  function u32(v) {
    return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
  }

  function buildZip(entries) {
    var localParts = [];
    var centralParts = [];
    var offset = 0;

    for (var i = 0; i < entries.length; i++) {
      var nameBytes = encodeUtf8(entries[i].name);
      var dataBytes = typeof entries[i].content === "string"
        ? encodeUtf8(entries[i].content)
        : entries[i].content;
      var crc = crc32(dataBytes);
      var size = dataBytes.length;

      var localHeader = new Uint8Array(
        [
          0x50, 0x4b, 0x03, 0x04, // Local file header signature
          20, 0,                  // Version needed
          0, 0x08,                // UTF-8 flag
          0, 0,                   // Compression: 0 (store)
          0, 0, 0, 0,             // Mod time & date
        ]
          .concat(u32(crc))
          .concat(u32(size))
          .concat(u32(size))
          .concat(u16(nameBytes.length))
          .concat(u16(0))
      );

      localParts.push(localHeader, nameBytes, dataBytes);

      var centralHeader = new Uint8Array(
        [
          0x50, 0x4b, 0x01, 0x02, // Central file header signature
          20, 0,                  // Version made by
          20, 0,                  // Version needed
          0, 0x08,                // UTF-8 flag
          0, 0,                   // Compression: 0 (store)
          0, 0, 0, 0,             // Mod time & date
        ]
          .concat(u32(crc))
          .concat(u32(size))
          .concat(u32(size))
          .concat(u16(nameBytes.length))
          .concat(u16(0))
          .concat(u16(0))
          .concat(u16(0))
          .concat(u16(0))
          .concat(u32(0))
          .concat(u32(offset))
      );
      centralParts.push(centralHeader, nameBytes);

      offset += localHeader.length + nameBytes.length + size;
    }

    var centralSize = centralParts.reduce(function (acc, p) { return acc + p.length; }, 0);
    var eocd = new Uint8Array(
      [
        0x50, 0x4b, 0x05, 0x06, // End of central dir signature
        0, 0, 0, 0,
      ]
        .concat(u16(entries.length))
        .concat(u16(entries.length))
        .concat(u32(centralSize))
        .concat(u32(offset))
        .concat(u16(0))
    );

    var totalLen = offset + centralSize + eocd.length;
    var out = new Uint8Array(totalLen);
    var pos = 0;
    for (var j = 0; j < localParts.length; j++) {
      out.set(localParts[j], pos);
      pos += localParts[j].length;
    }
    for (var k = 0; k < centralParts.length; k++) {
      out.set(centralParts[k], pos);
      pos += centralParts[k].length;
    }
    out.set(eocd, pos);
    return out;
  }

  function escXml(str) {
    return String(str === null || str === undefined ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  function colLetter(idx1) {
    var s = "";
    var n = idx1;
    while (n > 0) {
      var rem = (n - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function buildSheetXml(rows, colWidths, titleRows, hyperlinks) {
    var colsXml = colWidths
      .map(function (w, i) {
        return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>';
      })
      .join("");

    var rowsXml = rows
      .map(function (row, rIdx0) {
        var rIdx = rIdx0 + 1;
        var cellsXml = row
          .map(function (cell, cIdx0) {
            var val = cell[0];
            var styleIdx = cell[1];
            var ref = colLetter(cIdx0 + 1) + rIdx;
            if (val === null || val === undefined || val === "") {
              return '<c r="' + ref + '" s="' + styleIdx + '"/>';
            }
            if (typeof val === "number" && !Number.isNaN(val) && Number.isFinite(val)) {
              return '<c r="' + ref + '" s="' + styleIdx + '"><v>' + val + "</v></c>";
            }
            return (
              '<c r="' + ref + '" s="' + styleIdx + '" t="inlineStr"><is><t>' +
              escXml(val) +
              "</t></is></c>"
            );
          })
          .join("");
        var rowHt = rIdx === titleRows + 1 ? ' ht="24" customHeight="1"' : "";
        return '<row r="' + rIdx + '"' + rowHt + ">" + cellsXml + "</row>";
      })
      .join("");

    var hlXml = "";
    if (hyperlinks && hyperlinks.length) {
      hlXml =
        "<hyperlinks>" +
        hyperlinks
          .map(function (hl, idx) {
            return '<hyperlink ref="' + hl.ref + '" r:id="rId' + (idx + 1) + '"/>';
          })
          .join("") +
        "</hyperlinks>";
    }

    return (
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      "<cols>" + colsXml + "</cols>" +
      "<sheetData>" + rowsXml + "</sheetData>" +
      hlXml +
      "</worksheet>"
    );
  }

  function buildStylesXml() {
    return (
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<numFmts count="3">' +
      '<numFmt numFmtId="164" formatCode="#,##0"/>' +
      '<numFmt numFmtId="165" formatCode="#,##0.00"/>' +
      '<numFmt numFmtId="166" formatCode="&quot;Rp &quot;#,##0"/>' +
      "</numFmts>" +
      '<fonts count="5">' +
      '<font><sz val="10"/><name val="Calibri"/><color rgb="FF1E293B"/></font>' +
      '<font><b/><sz val="14"/><name val="Calibri"/><color rgb="FF0F172A"/></font>' +
      '<font><b/><sz val="10"/><name val="Calibri"/><color rgb="FFFFFFFF"/></font>' +
      '<font><b/><sz val="10"/><name val="Calibri"/><color rgb="FF0F172A"/></font>' +
      '<font><u/><sz val="10"/><name val="Calibri"/><color rgb="FF2563EB"/></font>' +
      "</fonts>" +
      '<fills count="4">' +
      '<fill><patternFill patternType="none"/></fill>' +
      '<fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FF0F172A"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/></patternFill></fill>' +
      "</fills>" +
      '<borders count="2">' +
      "<border><left/><right/><top/><bottom/><diagonal/></border>" +
      '<border>' +
      '<left style="thin"><color rgb="FFCBD5E1"/></left>' +
      '<right style="thin"><color rgb="FFCBD5E1"/></right>' +
      '<top style="thin"><color rgb="FFCBD5E1"/></top>' +
      '<bottom style="thin"><color rgb="FFCBD5E1"/></bottom>' +
      "</border>" +
      "</borders>" +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="12">' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyBorder="1"/>' +
      '<xf numFmtId="0" fontId="1" fillId="0" borderId="0"/>' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>' +
      '<xf numFmtId="0" fontId="2" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="center"/></xf>' +
      '<xf numFmtId="164" fontId="0" fillId="0" borderId="1" applyNumberFormat="1" applyBorder="1"/>' +
      '<xf numFmtId="165" fontId="0" fillId="0" borderId="1" applyNumberFormat="1" applyBorder="1"/>' +
      '<xf numFmtId="166" fontId="0" fillId="0" borderId="1" applyNumberFormat="1" applyBorder="1"/>' +
      '<xf numFmtId="0" fontId="3" fillId="3" borderId="1" applyFont="1" applyFill="1" applyBorder="1"/>' +
      '<xf numFmtId="164" fontId="3" fillId="3" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1"/>' +
      '<xf numFmtId="165" fontId="3" fillId="3" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1"/>' +
      '<xf numFmtId="166" fontId="3" fillId="3" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1"/>' +
      '<xf numFmtId="0" fontId="4" fillId="0" borderId="1" applyFont="1" applyBorder="1"/>' +
      "</cellXfs>" +
      "</styleSheet>"
    );
  }

  function round(v, dec) {
    if (v === null || v === undefined || v === "") return "";
    var factor = Math.pow(10, dec || 0);
    return Math.round(Number(v) * factor) / factor;
  }

  function buildBBMXlsxBytes(data, opts) {
    opts = opts || {};
    var company = (opts.companyName || "Armada Logistik").toUpperCase();
    var filterDesc = opts.filterDesc || "Semua Periode & Semua Armada";
    var logs = data.logs || [];
    var perVehicle = data.per_vehicle || [];
    var summary = data.summary || {};

    var s1Rows = [
      [["LAPORAN DATA PENGISIAN BBM - " + company, 1]],
      [["Filter: " + filterDesc, 2]],
      [],
      [
        ["No", 3],
        ["Tanggal & Jam", 3],
        ["Nopol Kendaraan", 3],
        ["Nama Driver", 3],
        ["KM Sebelum", 3],
        ["KM Pengisian", 3],
        ["Jarak Tempuh (KM)", 3],
        ["Jenis BBM", 3],
        ["Jumlah (Liter)", 3],
        ["Total Biaya (Rp)", 3],
        ["Efisiensi (KM/L)", 3],
        ["Lokasi SPBU", 3],
        ["Penyimpanan Foto", 3],
        ["Link Foto (Google Drive)", 3],
        ["Catatan", 3],
      ],
    ];
    var s1Hyperlinks = [];

    for (var i = 0; i < logs.length; i++) {
      var l = logs[i];
      var rowNum = s1Rows.length + 1;
      var url = l.photo_url || "";
      var isHttp = url.indexOf("http") === 0;
      var storageLabel = l.photo_storage === "gdrive" ? "Google Drive" : (url ? "Lokal Browser" : "-");
      if (isHttp) {
        s1Hyperlinks.push({ ref: "N" + rowNum, url: url });
      }
      var linkText = isHttp ? url : (url ? "(Tersimpan di browser perangkat)" : "-");

      s1Rows.push([
        [i + 1, 4],
        [String(l.filled_at || "").replace("T", " "), 0],
        [l.nopol || "", 0],
        [l.driver_name || "-", 0],
        [l.prev_km !== null && l.prev_km !== undefined ? round(l.prev_km, 1) : "", 4],
        [round(l.odometer_km, 1), 4],
        [l.distance_km !== null && l.distance_km !== undefined ? round(l.distance_km, 1) : "", 4],
        [l.fuel_type || "", 0],
        [round(l.liters || 0, 2), 5],
        [round(l.total_cost || 0, 0), 6],
        [l.km_per_liter !== null && l.km_per_liter !== undefined ? round(l.km_per_liter, 2) : "", 5],
        [l.spbu_location || "-", 0],
        [storageLabel, 0],
        [linkText, isHttp ? 11 : 0],
        [l.notes || "", 0],
      ]);
    }

    s1Rows.push([
      ["TOTAL", 7],
      ["", 7],
      [(summary.total_vehicles || 0) + " Armada", 7],
      [(summary.total_fills || 0) + " Transaksi", 7],
      ["", 7],
      ["", 7],
      [round(summary.total_distance_km || 0, 1), 8],
      ["", 7],
      [round(summary.total_liters || 0, 2), 9],
      [round(summary.total_cost || 0, 0), 10],
      [summary.avg_km_per_liter !== null && summary.avg_km_per_liter !== undefined ? round(summary.avg_km_per_liter, 2) : "", 9],
      ["", 7],
      ["", 7],
      ["", 7],
      ["", 7],
    ]);

    var s1Xml = buildSheetXml(
      s1Rows,
      [6, 20, 16, 18, 14, 14, 17, 13, 15, 18, 16, 24, 17, 44, 24],
      3,
      s1Hyperlinks
    );

    var s2Rows = [
      [["REKAP PEMAKAIAN BBM PER ARMADA - " + company, 1]],
      [["Filter: " + filterDesc, 2]],
      [],
      [
        ["No", 3],
        ["Nopol Kendaraan", 3],
        ["Nama / Unit", 3],
        ["Jenis Kendaraan", 3],
        ["Jumlah Pengisian", 3],
        ["KM Awal", 3],
        ["KM Akhir", 3],
        ["Total Jarak (KM)", 3],
        ["Total Liter", 3],
        ["Total Biaya (Rp)", 3],
        ["Rata-rata Efisiensi (KM/L)", 3],
        ["Pengisian Terakhir", 3],
      ],
    ];

    for (var j = 0; j < perVehicle.length; j++) {
      var v = perVehicle[j];
      s2Rows.push([
        [j + 1, 4],
        [v.nopol || "", 0],
        [v.nama_kendaraan || "-", 0],
        [v.jenis_kendaraan || "-", 0],
        [v.total_fills || 0, 4],
        [v.min_km !== null && v.min_km !== undefined ? round(v.min_km, 1) : "", 4],
        [v.max_km !== null && v.max_km !== undefined ? round(v.max_km, 1) : "", 4],
        [round(v.total_distance_km || 0, 1), 4],
        [round(v.total_liters || 0, 2), 5],
        [round(v.total_cost || 0, 0), 6],
        [v.avg_km_per_liter !== null && v.avg_km_per_liter !== undefined ? round(v.avg_km_per_liter, 2) : "", 5],
        [String(v.last_filled_at || "").replace("T", " "), 0],
      ]);
    }

    s2Rows.push([
      ["TOTAL", 7],
      [perVehicle.length + " Nopol", 7],
      ["", 7],
      ["", 7],
      [summary.total_fills || 0, 8],
      ["", 7],
      ["", 7],
      [round(summary.total_distance_km || 0, 1), 8],
      [round(summary.total_liters || 0, 2), 9],
      [round(summary.total_cost || 0, 0), 10],
      [summary.avg_km_per_liter !== null && summary.avg_km_per_liter !== undefined ? round(summary.avg_km_per_liter, 2) : "", 9],
      ["", 7],
    ]);

    var s2Xml = buildSheetXml(
      s2Rows,
      [6, 16, 20, 22, 17, 14, 14, 17, 15, 19, 23, 20],
      3,
      []
    );

    var extraContentType = s1Hyperlinks.length
      ? '<Override PartName="/xl/worksheets/_rels/sheet1.xml.rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      : "";

    var entries = [
      {
        name: "[Content_Types].xml",
        content:
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
          '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
          '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
          '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
          extraContentType +
          "</Types>",
      },
      {
        name: "_rels/.rels",
        content:
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
          "</Relationships>",
      },
      {
        name: "xl/workbook.xml",
        content:
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
          'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
          "<sheets>" +
          '<sheet name="Data Pengisian BBM" sheetId="1" r:id="rId1"/>' +
          '<sheet name="Rekap Per Armada" sheetId="2" r:id="rId2"/>' +
          "</sheets></workbook>",
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content:
          '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
          '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
          '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
          "</Relationships>",
      },
      { name: "xl/styles.xml", content: buildStylesXml() },
      { name: "xl/worksheets/sheet1.xml", content: s1Xml },
      { name: "xl/worksheets/sheet2.xml", content: s2Xml },
    ];

    if (s1Hyperlinks.length) {
      var relsXml =
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        s1Hyperlinks
          .map(function (hl, idx) {
            return (
              '<Relationship Id="rId' +
              (idx + 1) +
              '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="' +
              escXml(hl.url) +
              '" TargetMode="External"/>'
            );
          })
          .join("") +
        "</Relationships>";
      entries.push({ name: "xl/worksheets/_rels/sheet1.xml.rels", content: relsXml });
    }

    return buildZip(entries);
  }

  root.BBMXlsx = {
    buildBBMXlsxBytes: buildBBMXlsxBytes,
  };
})(typeof window !== "undefined" ? window : globalThis);
