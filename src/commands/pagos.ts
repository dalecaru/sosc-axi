import { cobropago, writeHelp } from "../cobropago.ts";
import type { Command } from "./index.ts";

const help = `usage: sosc-axi pagos [--periodo <periodo> | --desde <fecha> --hasta <fecha>] [--pagina <n>] [--registros <n>] [--usuario <email>]
${writeHelp("pagos")}Lists the payments (money out) of the active CUIT (\`sosc-axi cuits use\` selects it).
examples:
  sosc-axi pagos
  sosc-axi pagos --periodo mes_anterior --pagina 2
  sosc-axi pagos --desde 2026-09-01 --hasta 2026-09-30
  sosc-axi pagos view 930159905
  sosc-axi pagos view 930159905 --body > pago.json
  sosc-axi pagos create --file pago.json --dry-run
  sosc-axi pagos delete 930159905 --yes
`;

export const pagos: Command = {
  name: "pagos",
  summary: "List payments (money out) of the active CUIT; view, create, update and delete manage them",
  help,
  module: "Pagos",
  run: cobropago("pagos"),
};
