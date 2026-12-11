"""Exporta todas las hojas del XLSX para una instantánea histórica de solo lectura.

Uso: python scripts/export-gda-workbook.py <libro.xlsx> <salida.json>
"""
import datetime
import hashlib
import itertools
import json
import sys

import openpyxl


def clean(value):
    if isinstance(value, (datetime.datetime, datetime.date, datetime.time)):
        return value.isoformat()
    if isinstance(value, datetime.timedelta):
        return value.total_seconds()
    return value


def export_workbook(path):
    with open(path, "rb") as source:
        sha256 = hashlib.sha256(source.read()).hexdigest()
    formulas = openpyxl.load_workbook(path, data_only=False, read_only=True)
    values = openpyxl.load_workbook(path, data_only=True, read_only=True)
    try:
        if formulas.sheetnames != values.sheetnames:
            raise ValueError("Las hojas del libro no coinciden.")
        sheets = []
        for formula_sheet, value_sheet in zip(formulas, values):
            rows = []
            columns = 0
            for index, (formula_row, value_row) in enumerate(
                itertools.zip_longest(formula_sheet.iter_rows(), value_sheet.iter_rows()),
                start=1,
            ):
                if formula_row is None or value_row is None or len(formula_row) != len(value_row):
                    raise ValueError(f"Dimensiones inconsistentes en {formula_sheet.title}, fila {index}.")
                cells = [clean(cell.value) for cell in value_row]
                last = max(
                    (i for i, (formula, value) in enumerate(zip(formula_row, value_row), 1)
                     if formula.value is not None or value.value is not None),
                    default=0,
                )
                if last:
                    rows.append({"row": index, "cells": cells[:last]})
                    columns = max(columns, last)
            sheets.append({"name": formula_sheet.title, "columns": columns, "rows": rows})
        return {"source_sha256": sha256, "sheets": sheets}
    finally:
        formulas.close()
        values.close()


def main():
    if len(sys.argv) != 3:
        raise SystemExit("Uso: python scripts/export-gda-workbook.py <libro.xlsx> <salida.json>")
    result = export_workbook(sys.argv[1])
    with open(sys.argv[2], "w", encoding="utf-8") as output:
        json.dump(result, output, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    print(f"Hojas: {len(result['sheets'])}; filas: {sum(len(sheet['rows']) for sheet in result['sheets'])}.")


if __name__ == "__main__":
    main()
