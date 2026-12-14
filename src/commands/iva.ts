import { api } from "../api.ts";
import { parse } from "../args.ts";
import { activeCuit } from "../auth.ts";
import { cents, num, PERIODO_FISCAL_FLAGS, periodoFiscal, str } from "../comprobantes.ts";
import { loadStore } from "../store.ts";
import type { Command } from "./index.ts";

const help = `usage: sosc-axi iva [--ejercicio <AAAA>] [--anio <AAAA>] [--mes <MM>] [--usuario <email>]
flags:
  --ejercicio   fiscal year (default this year)
  --mes         one month (01-12) instead of the whole ejercicio
  --anio        calendar year of --mes (default the ejercicio)
Shows the F2002 (IVA por actividad) of the active CUIT (\`sosc-axi cuits use\` selects it): débito and crédito
fiscal per alícuota, notas de crédito, compras no gravadas, operaciones exentas, retenciones,
percepciones sufridas, pagos a cuenta and saldo anterior.
Each percepción row's \`origen\` names its API section. For \`ivatomableacuenta\`,
\`monto\` reverses the API sign to show the amount suffered. For \`percepciones\`,
\`pagos_a_cuenta\` and \`saldo_anterior\`, \`monto\` keeps the API sign.
examples:
  sosc-axi iva --mes 09
  sosc-axi iva --ejercicio 2025
`;

type Row = Record<string, unknown>;

const debito = (r: Row) => ({
  actividad: str(r.codactividad),
  descripcion: str(r.descripcion),
  alicuota: num(r.alicuota),
  neto: cents(num(r.montoneto)),
  iva: cents(num(r.montoiva)),
  total: cents(num(r.total)),
});

const credito = (r: Row) => ({
  descripcion: str(r.descripcion),
  alicuota: num(r.alicuota),
  neto: cents(num(r.montoneto)),
  iva: cents(num(r.montoiva)),
  no_computable: cents(num(r.montoivanocomputable)),
  total: cents(num(r.total)),
});

const cuenta = (r: Row) => ({
  descripcion: str(r.descripcion),
  rubro: str(r.rubro),
  fecha: str(r.fecha).slice(0, 10),
  comprobante: str(r.numero),
  monto: cents(num(r.montoneto)),
});

const percepcion = (r: Row, origen: "percepciones" | "ivatomableacuenta", comprobante: unknown, monto: number) => ({
  origen,
  descripcion: str(r.descripcion),
  rubro: str(r.rubro),
  fecha: str(r.fecha).slice(0, 10),
  cuit: str(r.cuit),
  comprobante: str(comprobante),
  monto: cents(monto),
});

async function run(args: string[]) {
  const { values } = parse("iva", args, PERIODO_FISCAL_FLAGS);
  const p = periodoFiscal(values);
  const [usuario, cuit, jwtc] = await activeCuit(loadStore(), values.usuario);
  const res = await api<Record<string, Row[] | undefined>>(`/iva/listado/${p.ejercicio}?${p.query}`, {
    token: jwtc,
    usuario,
  });
  const rows = (key: string) => (Array.isArray(res?.[key]) ? res[key] : []);
  const sections = {
    debito: rows("debitofiscal").map(debito),
    nc_emitidas: rows("ncemitidas").map(debito),
    credito: rows("creditofiscal").map(credito),
    nc_recibidas: rows("ncrecibidas").map(credito),
    no_gravadas: rows("cfacuenta").map((r) => ({
      descripcion: str(r.descripcion),
      condicion: str(r.condicioniva),
      neto: cents(num(r.montoneto)),
    })),
    exentas: rows("ngexentas").map((r) => ({
      actividad: str(r.codactividad),
      descripcion: str(r.descripcion),
      // The spec gives the three entries under "" no individual field names.
      detalle: Array.isArray(r[""]) ? r[""] : [],
      ivasimple: str(r.ivasimple),
    })),
    // The API lists every retención account, null when nothing was booked to it.
    retenciones: rows("retenciones")
      .filter((r) => r.montoneto != null)
      .map((r) => ({ descripcion: str(r.descripcion), monto: cents(num(r.montoneto)) })),
    // In #77's live check, percepciones was empty; IVA percepciones sufridas were booked negative in ivatomableacuenta.
    percepciones: [
      ...rows("percepciones").map((r) => percepcion(r, "percepciones", r.numeroretencion, num(r.montoneto))),
      ...rows("ivatomableacuenta").map((r) =>
        percepcion(r, "ivatomableacuenta", r.numeropercepcion, -num(r.montoneto)),
      ),
    ],
    pagos_a_cuenta: rows("ivaacuenta").map(cuenta),
    saldo_anterior: rows("saldoanterior").map(cuenta),
    inconsistencias: rows("inconsistencia").map((r) => ({
      memo: str(r.memo_inconsistencia),
      total: cents(num(r.total)),
    })),
  };
  const present = Object.entries(sections).filter(([, v]) => v.length);
  if (!present.length) return { iva: `0 movimientos in ${p.when}` };
  return { cuit: cuit.cuit, periodo: p.when, ...Object.fromEntries(present) };
}

export const iva: Command = {
  name: "iva",
  summary: "F2002 IVA por actividad of the active CUIT: fiscal activity and saldo anterior",
  help,
  module: "IVA",
  run,
};
