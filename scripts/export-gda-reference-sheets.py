"""Exporta las hojas de referencia del Excel de GDA a JSON (valores calculados, fila a fila).
Uso: python scripts/export-gda-reference-sheets.py <libro.xlsx> <salida.json>
"""
import datetime
import json
import sys

import openpyxl

SHEETS = ["Instrucciones", "Listas", "Pruebas", "Gastos mensuales", "Informe técnico"]


def clean(value):
    if isinstance(value, (datetime.datetime, datetime.date)):
        return value.isoformat()
    return value


def main():
    book = openpyxl.load_workbook(sys.argv[1], data_only=True)
    out = {}
    for name in SHEETS:
        rows = []
        for row in book[name].iter_rows():
            cells = [clean(cell.value) for cell in row]
            while cells and cells[-1] in (None, ""):
                cells.pop()
            if cells:
                rows.append({"row": row[0].row, "cells": cells})
        out[name] = rows
    with open(sys.argv[2], "w", encoding="utf-8") as handle:
        json.dump(out, handle, ensure_ascii=False)
    print({name: len(rows) for name, rows in out.items()})


main()
