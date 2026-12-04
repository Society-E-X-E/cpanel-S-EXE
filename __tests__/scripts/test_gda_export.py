import json
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

import openpyxl


ROOT = Path(__file__).resolve().parents[2]
EXPORTER = ROOT / "scripts" / "export-gda-stock.py"
DIAGNOSTIC = ROOT / "scripts" / "import-gda-stock.cjs"


class GdaHistoryExportTest(unittest.TestCase):
    def test_historical_and_automatic_sales_remain_independent(self):
        with tempfile.TemporaryDirectory() as directory:
            workbook_path = Path(directory) / "source.xlsx"
            export_path = Path(directory) / "export.json"
            workbook = openpyxl.Workbook()
            for _ in range(13):
                workbook.create_sheet()
            catalog = workbook.worksheets[2]
            for col, value in enumerate(["SRV-01", "Servicio actual", "Servicio", None, None, 1000], 1):
                catalog.cell(5, col, value)
            catalog.cell(5, 20, "Factura actual")
            sales = workbook.worksheets[3]
            historical = [datetime(2026, 1, 2), " Servicio anterior ", "SRV-01", "Servicio", 2, 400, 0, 800, "Efectivo", " Nota original ", 0, 800, 400]
            automatic = [datetime(2026, 2, 3), "Servicio anterior", "SRV-01", "Servicio", 1, 300, 0, 300, "Abono", None, 0, 300, 300, "AB-001"]
            for col, value in enumerate(historical, 1):
                if value is not None:
                    sales.cell(5, col, value)
            for col, value in enumerate(automatic, 1):
                if value is not None:
                    sales.cell(2003, col, value)
            workbook.worksheets[5].cell(5, 9, None)
            workbook.worksheets[4].cell(5, 8, "AB-001")
            workbook.worksheets[4].cell(5, 5, 300)
            workbook.worksheets[6].cell(5, 3, "Resmas")
            workbook.worksheets[7].cell(15, 2, "Ingreso")
            workbook.worksheets[8].cell(36, 5, 1500)
            workbook.worksheets[13].cell(13, 2, 23)
            workbook.save(workbook_path)
            workbook.close()

            subprocess.run(
                [sys.executable, str(EXPORTER), str(workbook_path), str(export_path)],
                cwd=ROOT, check=True, capture_output=True, text=True,
            )
            data = json.loads(export_path.read_text(encoding="utf-8"))
            self.assertEqual(len(data["sales"]), 1)
            self.assertEqual(len(data["automatic_sales"]), 1)
            sale = data["sales"][0]
            self.assertEqual(sale["item"], " Servicio anterior ")
            self.assertEqual(sale["note"], " Nota original ")
            self.assertEqual(sale["source_cells"][2:4], ["SRV-01", "Servicio"])
            self.assertEqual(sale["source_cells"][7], 800)
            self.assertEqual(data["automatic_sales"][0]["source_cells"][13], "AB-001")
            self.assertEqual(data["items"][0]["source_cells"][19], "Factura actual")
            self.assertEqual(data["source_sheets"]["payments"][0]["cells"][7], "AB-001")
            self.assertEqual(data["source_sheets"]["expenses"][0]["cells"][2], "Resmas")
            self.assertEqual(data["source_sheets"]["cash"][0]["row"], 15)
            self.assertEqual(data["source_sheets"]["investment"][0]["cells"][4], 1500)
            self.assertEqual(data["source_sheets"]["hooks"][0]["cells"][1], 23)

            result = subprocess.run(
                ["node", str(DIAGNOSTIC), str(export_path)],
                cwd=ROOT, check=True, capture_output=True, text=True, encoding="utf-8",
            )
            self.assertIn("ventas históricas directas: 1", result.stdout)
            self.assertIn("ventas automáticas: 1", result.stdout)
            self.assertNotIn("producto no encontrado", result.stdout)

            blocked = subprocess.run(
                ["node", str(DIAGNOSTIC), str(export_path), "--apply"],
                cwd=ROOT, capture_output=True, text=True, encoding="utf-8",
            )
            self.assertNotEqual(blocked.returncode, 0)
            self.assertIn("Importación bloqueada", blocked.stderr)


if __name__ == "__main__":
    unittest.main()
