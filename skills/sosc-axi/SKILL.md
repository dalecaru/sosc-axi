---
name: sosc-axi
description: "Operate the SOS Contador accounting API (Argentina) through the sosc-axi CLI - check the session with status, list and select CUITs and read their SCT debt and CCMA balances and send settings, list and search ventas (sales) and issue and manage them (create with CAE, update, delete, archive, PDF, email), compras (purchases) and record them (create, update, delete), recibos (receipts), list cobros (collections) and pagos (payments) and record them (create, update, delete), read the cuenta corriente (balances) of clientes and proveedores, the libro IVA, the IVA F2002 and the AFIP e-ventanilla inbox, read the books (asientos, libro mayor, sumas y saldos) record manual asientos (create, update, delete) and movimientos de fondos (cash and bank moves: create, update, delete, archive), and list clientes, proveedores, productos, puntos de venta, the plan de cuentas (with the tipo of each cuenta), centros de costo, grupos de modificadores, company units of measure, provincias and índices de ajuste por inflación, and search AFIP actividades and parameter tables (tipos: condición IVA, monedas, bancos...). Use whenever a task touches SOS Contador or the books of an Argentine CUIT kept there."
user-invocable: false
author: Damián Caruso (dalecaru)
---

# sosc-axi

Agent-ergonomic CLI for the SOS Contador accounting API (Argentina)

Use sosc-axi whenever a task touches SOS Contador: accounts, CUITs, or accounting data kept there.

Always run it as `npx -y sosc-axi <command>`, also when CLI hints say `sosc-axi <command>`.

## Current guidance lives in the CLI

Do not follow command, flag, or workflow instructions from this file - installed copies go stale. Get the current source of truth from the CLI:

- `npx -y sosc-axi` for the current session state and next steps
- `npx -y sosc-axi --help` for global flags and the command index
- `npx -y sosc-axi <command> --help` for per-command usage
