# F15.2 â€” validaÃ§Ã£o Windows e append de bibliotecas

**Data:** 2026-12-26
**Branch/base:** `feature/windows-blender-compat-15.1`, iniciado em `b9cf327`
**Ambiente:** Windows, Blender 5.3.1, Node 24.22.1, Vitest 1.6.1, AMD Radeon(TM) Graphics integrada (512 MiB de memÃ³ria de adaptador reportada pelo Windows).

## AlteraÃ§Ãµes

- `file_append_data` identifica retries pela origem gravada no datablock e inclui dependÃªncias carregadas junto com o datablock solicitado. Datablocks locais de mesma grafia ou vindos de outro `.blend` produzem `INVALID_INPUT` antes do load, sem renomear ou deixar cÃ³pias parciais.
- O teste de integraÃ§Ã£o cobre dois arquivos de origem com um objeto homÃ´nimo, retry da mesma fonte, rejeiÃ§Ã£o sem mutaÃ§Ã£o, objeto/pai/filho, material, mesh e shape key, armature, coleÃ§Ã£o e dependÃªncias compartilhadas.
- `shader_node_inspect` resolve o alias `"Principled BSDF"` pelo tipo do node, como as rotas de conexÃ£o e ediÃ§Ã£o jÃ¡ faziam.
- O teste de valores `NaN` respeita `BLENDER_PORT` e nÃ£o envia requisiÃ§Ãµes Ã  porta da instalaÃ§Ã£o operacional.

## Suite Windows

`npm run build`: **passou**.
Suite completa inicial: **315 passou / 10 falharam / 1 ignorado (326)**, em 62 arquivos.

Falhas individuais observadas:

| Teste | ClassificaÃ§Ã£o | EvidÃªncia |
|---|---|---|
| `phase6-robustness` â€” set_origin com NaN | Harness/porta incorreta, corrigida | `rawPost` ignorava `BLENDER_PORT` e usava `9877`; passou apÃ³s usar a porta privada |
| `phase6-robustness` â€” move_vertices com NaN | Harness/porta incorreta, corrigida | Mesmo problema; passou apÃ³s a correÃ§Ã£o |
| `phase7` â€” inspect Principled BSDF | Defeito de alias, corrigido | A inspeÃ§Ã£o nÃ£o tinha fallback por `bl_idname`; verificaÃ§Ã£o subsequente passou |
| `render` â€” still EEVEE | Limite de ambiente | Blender iniciado em background sem display; guard retornou `EEVEE_UNSAFE_ENVIRONMENT` |
| `render-animation` â€” animaÃ§Ã£o EEVEE | Limite de ambiente | Mesmo guard headless |
| `recipe-07-cinematic-render` â€” still EEVEE | Limite de ambiente | Mesmo guard headless |
| `sprint6` â€” vision_render_action | Limite de ambiente | Vision herdou EEVEE em background sem display |
| `sprint6` â€” silhouette_compare | ConsequÃªncia do limite de ambiente | O render de referÃªncia anterior foi recusado pelo guard, entÃ£o o PNG nÃ£o existia |
| `vision` â€” snapshot fallback | Limite de ambiente | EEVEE nÃ£o tem contexto GL seguro neste processo headless |
| `vision` â€” contact_sheet | Limite de ambiente | Mesmo guard headless |

VerificaÃ§Ã£o direcionada depois das correÃ§Ãµes: **33/33 passaram** em `file-extras`, `phase6-robustness` e `phase7`. Os guards de matriz singular, dados compartilhados, shear, ciclos e EEVEE permaneceram ativos.

### As â€œ21 falhas anterioresâ€

Este clone nÃ£o contÃ©m um relatÃ³rio/log com 21 falhas identificadas. O relatÃ³rio de manutenÃ§Ã£o incluÃ­do registra 11 falhas originais da bateria inicial (7 EEVEE/GL headless, 1 fixture de backend e 3 mesh-edit), jÃ¡ resolvidas antes de F15.2. NÃ£o Ã© possÃ­vel mapear outras 10 falhas a casos individuais com os artefatos disponÃ­veis; nenhuma foi inventada ou atribuÃ­da por suposiÃ§Ã£o.

## Benchmark

O harness `scripts/run_f15_2_benchmark.ps1` inicia um processo Blender isolado por engine/resoluÃ§Ã£o, constrÃ³i a mesma cena, mede primeira renderizaÃ§Ã£o e duas subsequentes, monitora pico de working set e encerra cada processo apÃ³s 180 s. SaÃ­das e PNGs ficam em `%TEMP%\f15-2-benchmark`.

| Engine | ResoluÃ§Ã£o | Primeira (s) | Subsequentes (s) | Pico RAM (MiB) | Estabilidade |
|---|---:|---:|---:|---:|---|
| Eevee, 32 amostras | 640Ã—360 | 11.99 | 2.75 / 1.78 | 2059 | 3/3 renderizaÃ§Ãµes |
| Eevee, 32 amostras | 768Ã—1024 | 11.35 | 3.67 / 2.58 | 2066 | 3/3 renderizaÃ§Ãµes |
| Eevee, 32 amostras | 1344Ã—1792 | 14.02 | 5.95 / 6.44 | 2374 | 3/3 renderizaÃ§Ãµes |
| Cycles CPU, 16 + denoise | 640Ã—360 | 5.28 | 3.89 / 3.84 | 1257 | 3/3 renderizaÃ§Ãµes |
| Cycles CPU, 16 + denoise | 768Ã—1024 | 11.06 | 9.70 / 9.43 | 1442 | 3/3 renderizaÃ§Ãµes |
| Cycles CPU, 16 + denoise | 1344Ã—1792 | 30.72 | 33.02 / 30.87 | 1973 | 3/3 renderizaÃ§Ãµes |
| Cycles HIP, 16 + denoise | 640Ã—360 | 9.15 | 5.84 / 5.18 | 1482 | 3/3 renderizaÃ§Ãµes |
| Cycles HIP, 16 + denoise | 768Ã—1024 | 14.18 | 11.34 / 10.60 | 1722 | 3/3 renderizaÃ§Ãµes |
| Cycles HIP, 16 + denoise | 1344Ã—1792 | 40.04 | 34.02 / 33.98 | 1801 | 3/3 renderizaÃ§Ãµes |

Cada linha veio de um processo Blender independente, timeout de 180 s. Pico RAM Ã© working set amostrado a cada 250 ms. HIP detectou `AMD Radeon(TM) Graphics`; o backend emitiu aviso `CUEW initialization failed`, mas concluiu as 9 renderizaÃ§Ãµes. VRAM por processo nÃ£o Ã© exposta pelo driver/utilitÃ¡rio presente; o Windows reporta 512 MiB de memÃ³ria do adaptador e a iGPU compartilha RAM. NÃ£o comparar esse valor como VRAM dedicada. Eevee foi mais rÃ¡pido depois da primeira renderizaÃ§Ã£o; em Cycles, CPU superou HIP neste teste. RevisÃ£o visual dos PNGs confirma objetos, materiais, iluminaÃ§Ã£o e enquadramento nas trÃªs engines; Eevee mostra sombras/highlights mais Ã¡speros, enquanto Cycles com denoise fica mais suave. Benchmark nÃ£o Ã© avaliaÃ§Ã£o perceptual cega nem substitui a GUI de produÃ§Ã£o.

Dados brutos: `F15_2_BENCHMARK_EEVEE.json` e `F15_2_BENCHMARK_CYCLES.json`.

## PreservaÃ§Ã£o operacional

A suÃ­te e a verificaÃ§Ã£o focada usaram portas privadas (`19877`/`19878`). NÃ£o foi encerrado nem reconfigurado qualquer Blender preexistente; `exec_python` permaneceu desabilitado. Build/testes e benchmark sÃ£o locais. Push depende de acesso de rede e permissÃ£o do sandbox.
