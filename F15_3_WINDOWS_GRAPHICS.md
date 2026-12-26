# F15.3 — validação gráfica e caminhos de render no Windows

**Data:** 2026-12-26  
**Branch/base:** `feature/windows-blender-compat-15.1`, `ef0a381`  
**Ambiente:** Windows, Blender 5.3.1 em `C:\Program Files\Blender Foundation\Blender 5.3`, Node 24.22.1, Vitest 1.6.1.

## Worktree e preservação

`git worktree list --porcelain` lista somente este checkout, com HEAD `ef0a3811eb7a752320c05390b6138b29b853b80e`. O acesso de leitura aos metadados Git deste checkout funcionou; não existe entrada de worktree original no metadado local disponível para consultar. Nenhum arquivo ou processo de outro repositório foi tocado.

A instância Blender já aberta foi observada e preservada. Os testes usaram portas privadas `19879`, `19880`, `19881` e `19882`; `exec_python` permaneceu desabilitado.

## Reexecução da suíte F15.2

Primeira execução, com binário localizado automaticamente: não iniciou a suíte porque `findBlenderBinary()` não descobriu a instalação local. Com `BLENDER_BIN` explícito, a execução completa em Blender 5.3.1 resultou em **318 aprovados, 7 falhas, 1 ignorado (326)**.

As sete falhas se concentram em expectativas de render EEVEE implícito no background: `render.test`, `render-animation.test`, `recipe-07-cinematic-render`, `sprint6` (render de ação e comparação de silhueta) e `vision.test` (snapshot e contact sheet). Em cada caminho o addon recusou a renderização com `EEVEE_UNSAFE_ENVIRONMENT`; não houve crash. `environment-safety.test` confirmou render Cycles e preview de visão Cycles funcionais e manteve a asserção de recusa EEVEE.

As fixtures de render generalistas agora especificam Cycles com amostras baixas. O teste ambiental continua cobrindo explicitamente o bloqueio de EEVEE. A execução completa final passou: **325 aprovados, 1 ignorado (326), em 62 arquivos**.

## Por que o benchmark e o guard divergem

O benchmark F15.2 chamou `bpy.ops.render.render(write_still=True)` diretamente em Blender iniciado com `--background`, sem addon, sem endpoint HTTP e sem guard MCP. Ele demonstra que esse processo específico concluiu renderizações EEVEE. Não mede viewport, não exercita o handler nem cobre todas as configurações de driver/contexto que poderiam abortar outro processo.

O guard do addon usa política conservadora: em background só declara EEVEE seguro se há `DISPLAY` (caminho GLX verificado no Linux/Xvfb). Windows não fornece `DISPLAY`; a detecção atual não consulta uma sessão gráfica Windows nem prova que um contexto de render EEVEE pode ser criado com segurança. O fato de um benchmark independente ter funcionado é evidência útil para uma exceção futura, mas insuficiente para remover ou afrouxar o guard geral. Esta fase não altera essa política.

## Benchmark canônico

`scripts/f15_2_render_benchmark.py` é a definição reprodutível e permanente da cena: dez esferas com materiais, modificadores, chão, câmera e três luzes. Cada processo reconstrói a mesma cena via `--factory-startup`; não há `.blend` binário divergente. `scripts/run_f15_2_benchmark.ps1` executa processos independentes por engine/resolução, mede três renders (primeiro = cold; seguintes = warm) e amostra working set a cada 250 ms, com limite de 180 s. O script passou a registrar `background` e `platform`; `--quit-after <valor>` fecha uma sessão GUI descartável depois da captura.

Comparação pareada desta rodada: Blender 5.3.1, Windows, EEVEE, 32 amostras, 640×360, cena canônica, três renders por processo. O working set foi amostrado a cada 250 ms; duração de processo inclui inicialização e encerramento.

| Modo | Cold (s) | Warm 1 / 2 (s) | Pico working set (MiB) | Processo (s) | Resultado |
|---|---:|---:|---:|---:|---|
| Background sem addon | 10.51 | 1.95 / 2.24 | 2389 | 22.63 | 3/3 concluídos |
| GUI descartável sem addon | 9.87 | 3.93 / 2.28 | 2464 | 30.10 | 3/3 concluídos, fechada pelo timer |

Ambos os processos terminaram as renderizações. A primeira render GUI foi 0.64 s mais rápida; nos renders warm, a diferença variou (background mais rápido no primeiro warm, quase igual no segundo). O pico de working set GUI ficou 75 MiB acima. Uma execução por modo, três frames e uma cena sintética não sustentam conclusão geral de performance. O ensaio tampouco passou pelo addon: confirma o caminho do Blender puro nos dois modos, enquanto o MCP background continua recusado pelo guard.

Resultados EEVEE previamente coletados em Blender 5.3.1, todos os processos background, 32 amostras, 3/3 renders concluídos:

| Resolução | Cold (s) | Warm 1 / 2 (s) | Pico working set (MiB) |
|---|---:|---:|---:|
| 640×360 | 11.99 | 2.75 / 1.78 | 2059 |
| 768×1024 | 11.35 | 3.67 / 2.58 | 2066 |
| 1344×1792 | 14.02 | 5.95 / 6.44 | 2374 |

Estes valores são referência histórica F15.2, não medições desta rodada. Benchmark cold inclui compilação inicial de shader e criação do contexto; working set de processo não mede VRAM. A cena construída pelo script é a referência permanente em código; nenhum `.blend` binário foi adicionado.

## Recursos locais

Não foram encontrados add-ons com nomes MPFB/MakeHuman/VRM/VRoid nos diretórios de add-ons pesquisados, nem pastas correspondentes em `Documents`. Não foi feito download. Portanto, personagens VRoid/MPFB e suas licenças não foram validados nesta máquina.

## Recomendações de render

- **Preview de iteração e miniaturas/sprites:** use `vision_render_preview`/Cycles no background. Se EEVEE for requisito de velocidade, use uma sessão GUI já existente e operacional; não dependa de inferência por presença de GPU.
- **Sprites em lote:** mantenha resolução pequena, câmera/enquadramento fixos e amostragem baixa; registre cold e warm em processos separados ao comparar hosts.
- **Final:** use Cycles CPU/GPU ou EEVEE na GUI validada, conforme a cena e o look. O benchmark local encontrou EEVEE mais rápido após a primeira render, mas isso não valida a segurança do endpoint MCP background nem generaliza para outros drivers.

## Limitações abertas

- A comparação mede somente Blender puro e usa uma execução por modo; falta repetição estatística e teste do addon em GUI descartável para comparar o caminho MCP completo.
- A detecção segura de contexto EEVEE Windows continua sem probe não destrutivo: uma tentativa real de criar contexto pode abortar o próprio Blender, por isso não foi adicionada como teste de capacidade dentro do processo MCP.
- Sem fixture local e licença verificável, não há resultado de teste de personagem VRoid/MPFB.
