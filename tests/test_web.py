import base64
import io
import json
import os
import subprocess
import unittest
import xml.etree.ElementTree as ET
import zipfile

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PUBLIC_DIR = os.path.join(ROOT_DIR, "public")
JSC_PATH = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc"


class TestVercelWebApp(unittest.TestCase):
    def test_required_vercel_files_exist(self):
        required = [
            os.path.join(ROOT_DIR, "vercel.json"),
            os.path.join(PUBLIC_DIR, "index.html"),
            os.path.join(PUBLIC_DIR, "styles.css"),
            os.path.join(PUBLIC_DIR, "app.js"),
            os.path.join(PUBLIC_DIR, "xlsx.js"),
            os.path.join(PUBLIC_DIR, "Code.gs"),
        ]
        for path in required:
            self.assertTrue(os.path.isfile(path), f"Missing required file: {path}")

        with open(os.path.join(ROOT_DIR, "vercel.json"), "r", encoding="utf-8") as f:
            vc = json.load(f)
        self.assertEqual(vc.get("outputDirectory"), "public")

    def test_browser_xlsx_generator_via_jsc(self):
        self.assertTrue(os.path.isfile(JSC_PATH), "macOS jsc not found")
        xlsx_js_path = os.path.join(PUBLIC_DIR, "xlsx.js")
        driver_script = f"""
        load({json.dumps(xlsx_js_path)});
        var bytes = BBMXlsx.buildBBMXlsxBytes({{
          logs: [
            {{
              id: 1,
              filled_at: "2026-11-27T10:00:00",
              nopol: "B 9124 TXZ",
              driver_name: "Budi",
              prev_km: 124500,
              odometer_km: 124850,
              distance_km: 350,
              fuel_type: "Solar",
              liters: 35,
              total_cost: 238000,
              km_per_liter: 10,
              spbu_location: "SPBU Bekasi",
              photo_storage: "gdrive",
              photo_url: "https://drive.google.com/file/d/1TestDriveId/view",
              notes: "Full tank"
            }}
          ],
          per_vehicle: [
            {{
              nopol: "B 9124 TXZ",
              nama_kendaraan: "Truk Engkel",
              jenis_kendaraan: "Colt Diesel",
              total_fills: 1,
              min_km: 124500,
              max_km: 124850,
              total_distance_km: 350,
              total_liters: 35,
              total_cost: 238000,
              avg_km_per_liter: 10,
              last_filled_at: "2026-11-27T10:00:00"
            }}
          ],
          summary: {{
            total_fills: 1,
            total_vehicles: 1,
            total_distance_km: 350,
            total_liters: 35,
            total_cost: 238000,
            avg_km_per_liter: 10
          }}
        }}, {{ companyName: "PT Armada Web", filterDesc: "Semua Data" }});
        print(Array.from(bytes).join(","));
        """
        proc = subprocess.run(
            [JSC_PATH, "-e", driver_script],
            capture_output=True,
            text=True,
            check=True,
        )
        raw_bytes = bytes(int(x) for x in proc.stdout.strip().split(","))
        zf = zipfile.ZipFile(io.BytesIO(raw_bytes))
        names = set(zf.namelist())
        self.assertIn("xl/worksheets/sheet1.xml", names)
        self.assertIn("xl/worksheets/sheet2.xml", names)
        self.assertIn("xl/worksheets/_rels/sheet1.xml.rels", names)

        for name in names:
            ET.fromstring(zf.read(name))

        s1 = zf.read("xl/worksheets/sheet1.xml").decode("utf-8")
        rels = zf.read("xl/worksheets/_rels/sheet1.xml.rels").decode("utf-8")
        self.assertIn("B 9124 TXZ", s1)
        self.assertIn("https://drive.google.com/file/d/1TestDriveId/view", rels)


if __name__ == "__main__":
    unittest.main(verbosity=2)
