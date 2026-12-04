"""Exporta una instantánea del Excel de stock de GDA a JSON privado.

Uso: python scripts/export-gda-stock.py <archivo.xlsx> <salida.json>
La exportación es preliminar y no realiza ninguna importación.
"""
import json
import sys
from datetime import datetime

import openpyxl

CATALOG, SALES, PAYMENTS, PURCHASES, EXPENSES, CASH, INVESTMENT, HOOKS = 2, 3, 4, 5, 6, 7, 8, 13
SALES_LAST_ROW = 2002


def clean(value):
    if isinstance(value, str):
        return value.strip()
    return value


def number(value):
    return None if value in (None, "") else float(value)


def iso(value):
    return value.date().isoformat() if isinstance(value, datetime) else None


def source_cells(row, count):
    return [
        value.isoformat() if isinstance(value, datetime) else value
        for value in row[:count]
    ]


def source_rows(sheet, columns):
    rows = []
    for index, row in enumerate(sheet.iter_rows(max_col=columns, values_only=True), start=1):
        if any(value is not None for value in row):
            rows.append({"row": index, "cells": source_cells(row, columns)})
    return rows


wb = openpyxl.load_workbook(sys.argv[1], data_only=True)

items = []
for row in wb.worksheets[CATALOG].iter_rows(min_row=5, values_only=True):
    if not row[0] or not row[1]:
        continue
    items.append({
        "code": str(clean(row[0])),
        "name": clean(row[1]),
        "kind": clean(row[2]),
        "category": clean(row[3]) or "",
        "unit": clean(row[4]) or "",
        "price": number(row[5]),
        "initial_cost": number(row[6]),
        "initial_stock": number(row[7]) or 0,
        "min_stock": number(row[11]),
        "cached_stock": number(row[10]),
        "source_cells": source_cells(row, 20),
    })

sales = []
automatic_sales = []
for index, row in enumerate(wb.worksheets[SALES].iter_rows(min_row=5, values_only=True), start=5):
    if not row[0] and not row[1]:
        continue
    special = number(row[12])
    unit_price = special if special is not None else number(row[5])
    sale = {
        "row": index,
        "sold_at": iso(row[0]),
        "item": row[1],
        "quantity": number(row[4]),
        "unit_price": unit_price,
        "special_price": special is not None,
        "discount": number(row[6]) or 0,
        "payment_method": row[8],
        "note": row[9] if row[9] is not None else "",
        "source_cells": source_cells(row, 14),
    }
    (sales if index <= SALES_LAST_ROW else automatic_sales).append(sale)

purchases = []
for index, row in enumerate(wb.worksheets[PURCHASES].iter_rows(min_row=5, values_only=True), start=5):
    if not row[0] and not row[1]:
        continue
    purchases.append({
        "row": index,
        "purchased_at": iso(row[0]),
        "item": clean(row[1]),
        "quantity": number(row[3]),
        "total_cost": number(row[4]),
        "supplier": clean(row[6]) or "",
        "payment_method": clean(row[7]) or "",
        "invoice": clean(row[8]) or "",
    })

source_sheets = {
    "payments": source_rows(wb.worksheets[PAYMENTS], 28),
    "expenses": source_rows(wb.worksheets[EXPENSES], 6),
    "cash": source_rows(wb.worksheets[CASH], 19),
    "investment": source_rows(wb.worksheets[INVESTMENT], 14),
    "hooks": source_rows(wb.worksheets[HOOKS], 4),
}
with open(sys.argv[2], "w", encoding="utf-8") as handle:
    json.dump({"items": items, "sales": sales, "automatic_sales": automatic_sales, "purchases": purchases, "source_sheets": source_sheets}, handle, ensure_ascii=False, indent=1)
print(f"Artículos: {len(items)}, ventas directas: {len(sales)}, ventas automáticas: {len(automatic_sales)}, compras: {len(purchases)}")
