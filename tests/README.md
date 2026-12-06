# Tests

```bash
node tests/run.mjs            # headless
node tests/run.mjs --headed   # watch it
node tests/go-assignments.mjs # GO selection, curated categories, UniProt paging
node tests/xlsx-import.mjs   # prefixed/default XML namespaces and workbook upload
```

Needs Playwright with Chromium:

```bash
npm install          # dev-only; the app itself has no dependencies
npx playwright install chromium
```

## What it does

`run.mjs` is self-contained. It starts its own static server on a free port,
launches Chromium, and **blocks every outbound host** — so the offline and
degraded paths are exercised on every run, not just the happy path. The two
Enrichr endpoints are stubbed with a small GMT library so the real
download → parse → enrich → table → network chain still executes.

56 checks, grouped:

| Group | What it pins down |
|---|---|
| pure functions | hypergeometric vs exact integer arithmetic; BH; fold-change scale detection and conversion |
| load and classify | the example dataset parses, classifies, builds geometry and a hit index, and actually paints |
| cutoffs | the UI takes a fold change while state keeps log₂; stricter cutoffs call fewer proteins |
| protein list matching | separators, and that misses are reported |
| clusters | membership counts, per-cluster up/down, greying out |
| figure geometry | outside legends never overlap the plot; labels stay inside the axes and clear of legends; the square-grid lock holds across frame shapes |
| export | SVG is valid XML with named layers; transient hover chrome never reaches an export; settings round-trip through a PNG chunk |
| enrichment and network | the offline engine works with no enrichment server; nested terms produce edges; one colour is shared by table, network and plot; labelling is undoable |
| degraded paths | a blocked service throws a typed error with a readable message |

It also fails on **any** uncaught page error.

The GO assignment suite tests both `index.html` and the regenerated single-file
bundle. It checks ranking before the result limit, explicit term selection,
source provenance, row-specific curated groups, overlap priority controls,
format round trips, and UniProt pagination after a failed stream request.
Optional `CURATED_CSV_PATH` and `ORIGINAL_PNG_PATH` environment variables run a
private table against a saved figure's settings without committing those inputs.
`AUDIT_OUTPUT` writes the resulting row assignments as JSON.

Both suites accept `PLAYWRIGHT_MODULE` (an installed module's path) and
`PLAYWRIGHT_CHANNEL=chrome` to use an existing local test runtime.

The XLSX suite exercises compressed workbooks with default and prefixed XML
namespaces, custom sheet part paths, shared/inline/rich text, sparse cells, and
automatic selection of the data sheet. It uploads through the real file input
in both app builds. `CURATED_XLSX_PATH` optionally checks the private 241-row
protein workbook without including it in the repository. This suite accepts
the same Playwright environment variables.

## Writing more

Assert measured facts, not appearances. Much of this app is geometric or
numeric, where "looks right" and "is right" come apart easily — so the existing
checks compare label bounding boxes, grid cell dimensions to within 0.02 px, and
p-values against values computed by exact integer arithmetic.

Where an invariant is upheld by a specific function, **test through that
function**. The export-chrome check drives the real download button rather than
calling `plot.draw()`, because clearing the hover flag is the export's job, not
the renderer's — testing the renderer directly asserts a contract that was never
promised, and fails for the wrong reason.
