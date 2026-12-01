# Hardware compatibility

Open **Services → PC Builder → Validate configuration** in the isolated
`techops-search` stack. Select a category, then a catalogue reference or a
mapped business product. Set the quantity and enter the installed BIOS
version if available. Use **Full configuration** to check required components,
or **Selected relationships** for a subset. An existing build still has
**Check compatibility** in its detail and edit workflows.

A full configuration requires one CPU, motherboard, PSU, case and cooler,
plus at least one memory kit and storage drive. A discrete GPU is optional.
The check does not verify display support on a build without a discrete GPU.
RAM quantities refer to kits, so two 2-DIMM kits consume four slots. The
isolated catalogue has seven categories and contains no cooler data. Pick a
cooler from the business product list when available. Its recorded attributes
provide local evidence.

## Design

The React workspace calls Laravel through the existing authenticated API.
`CompatibilityService` evaluates typed specifications from the catalogue
or existing product attributes. The same evaluator serves saved builds and
standalone checks. `HardwareConfigurationService` resolves selections,
computes offer totals, applies stock and budget filters and revalidates
replacement configurations. Rules use no Python or LLM calls and perform
no writes. The original data, prices, inventory and mappings are read from
their existing tables.

The same rules produce `compatible`, `incompatible`, `warning` or
`unknown`. A hard failure wins over unknown or warning. A full validation
reports `verified: true` only when all applicable checks are compatible.
Relationship checks always set `verified: false`, even when every selected
relationship passes. Saved business builds retain their acceptance workflow.
Acceptance can proceed with unresolved checks, and confirmed incompatibility
blocks acceptance. A business acceptance does not grant a compatibility
guarantee.

| Checks | Interpretation |
| --- | --- |
| CPU socket and chipset | Exact socket match. CPU catalogue chipset lists establish listed support. Unlisted combinations remain unverified. |
| BIOS | Exact board and CPU pair with published firmware minimum. The initial verified pairs are Ryzen 5 9600X and Ryzen 7 9700X on ASUS ROG Strix B650-A Gaming WiFi, BIOS 2613 minimum. |
| Memory | CPU and board generation, kit capacity, and module count against board limits. Memory profiles, QVL and per-DIMM speed are outside the check. |
| GPU PCIe | A known unavailable primary slot fails. Lower link generation or electrical lane count is a warning. An unverified slot is unknown. |
| GPU case fit | Checks length, height, occupied slots and cable clearance separately. A part that fits only one documented layout remains unknown until the layout is verified. |
| GPU PSU cables | An exact board can list alternative cable requirements. Counts and ratings must be known for at least one path. Absence of an unverified connector count remains unknown. |
| PSU power | Checks published GPU system minimum and known CPU/GPU draw. The advisory estimate adds 50 W for other devices and 20% headroom. CPU TDP and GPU board power are reference values, and the estimate does not model transients or actual load. |
| Motherboard and PSU fit | Compare normalized form factors with explicitly supported case sizes. |
| Storage | Counts SATA ports and M.2 slots, checks NVMe drive lengths against documented slot sizes, and accounts for reviewed CPU-dependent slot restrictions. Missing electrical or size data stays unknown. |
| CPU cooler | Compare socket support, case height and recorded thermal rating. A lower nominal cooling rating warns. |

Exact-SKU supplemental values are versioned in configuration. Original
release fields and source notes remain in the imported records. Supplemental
sources include [ASUS CPU support](https://rog.asus.com/motherboards/rog-strix/rog-strix-b650-a-gaming-wifi-model/helpdesk_cpu/),
[MSI specifications](https://www.msi.com/Motherboard/MAG-B650-TOMAHAWK-WIFI/Specification),
[NVIDIA RTX 5080 FE user guide](https://www.nvidia.com/content/geforce-gtx/geforce-rtx-5080-user-guide-r2.pdf),
[Corsair RM850x specifications](https://www.corsair.com/us/en/p/psu/cp-9020270-na/rmx-series-rm850x-fully-modular-power-supply-cp-9020270-na)
and the [Fractal Meshify 2 Compact sheet](https://www.fractal-design.com/app/uploads/2021/02/Meshify-2-Compact_Product-Sheet_EN.pdf).
Generic GPU family records leave exact dimensions, cable requirements and
board power unknown.

## API

Endpoints use the `/api/v1/hardware-compatibility` prefix, Sanctum, and
`sales.create` plus `products.view`. Stock fields require `inventory.view`,
as does requesting the in-stock replacement filter. The server and UI are
enabled in the isolated Compose project.

| Method and path | Result |
| --- | --- |
| `GET /options` | Catalogue references and active mapped offers. |
| `GET /coverage` | Counts of known and unknown fields by category. |
| `POST /validate` | Overall status, verified flag, evaluated items, pricing, all rule results and issues. |
| `POST /alternatives` | Revalidated replacement rows and any remaining configuration issues. |

```json
{
  "items": [{"catalogue_id": 1, "quantity": 1}, {"product_id": 42, "quantity": 1}],
  "scope": "relationships",
  "bios_version": "2613"
}
```

Each item takes exactly one identity and a whole quantity from 1 to 24. A
manual unmapped product requires a category. Up to 24 lines are accepted.
The BIOS value applies to the selected motherboard. Recommendations reset
that value if the board changes. Findings include stable rule identifiers,
status, mandatory flag, affected categories and component IDs, actual and
expected values, and available source links.

Replace a line with `replace_index` (zero-based). Optional filters are
`in_stock` for the replacement quantity and `max_budget` for the entire
mapped subtotal. A budget requires all lines to be priced. Only mapped business
products contribute pricing, and catalogue references may appear when both
commercial filters are off. An alternative cannot leave a known incompatibility,
introduce a new mandatory issue or worsen an existing one. It must improve a
mandatory issue tied to the replacement or have all relevant mandatory checks
resolved. Remaining unknowns stay visible. Ranking prefers verified builds,
fewer remaining issues, mapped offers and lower prices, with stable tie breaks.

The evaluator checks the legacy saved-build label `ssd` as storage. Existing attributes retain their original source values. Numeric
case dimensions and power values require valid units and values. Board-slot
counts and explicit cable count zero remain distinct from missing data.

[Coverage, evaluation and regression report](hardware-compatibility-report.md)

