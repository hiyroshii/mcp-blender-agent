# Relatório de Manutenção — mcp-blender-agent (fork CutieFox Studio)

**Período:** 2026-12-25 (programa executado em um dia, em 16 etapas: Fases 1–14, 6.1 e 14.1, mais esta consolidação)
**Branch:** `feature/mcp-hardening-and-evolution` (a partir de `develop`; `main` intocada)
**Versões suportadas e validadas:** Blender **4.2.9 LTS** (piso de compatibilidade) e **5.3.1** (produção)
**Base:** fork de PoBruno/mcp-blender-agent @ a45012e (MIT, autoria preservada)

## 1. Objetivos e método

O programa nasceu das baterias artísticas 4.1–4.3 (frasco de poção, chapéu de feiticeira, grimório arcano), executadas só com as ferramentas do MCP, e de uma auditoria independente. Objetivos: endurecer a segurança, corrigir os defeitos que as baterias expuseram, fechar as lacunas de capacidade que forçaram improviso, e deixar tudo protegido por testes de regressão nas duas versões do Blender.

Método, mantido em todas as fases: **verificar antes de corrigir** (nenhuma observação virou "defeito" sem reprodução em código, sonda isolada ou teste); validar antes de mutar; erro estruturado e acionável em vez de alteração silenciosa; commits independentes por fase; suíte completa de regressão ao fim de cada fase; nenhum push ou merge sem autorização do mantenedor.

## 2. Resumo executivo — antes e depois

| Dimensão | Antes | Depois |
|---|---|---|
| Autenticação bridge↔addon | Nenhuma (qualquer processo local chamava qualquer rota, inclusive shutdown) | Token interno compartilhado, Host/Origin validados, teto de corpo, guarda de caminhos com raízes permitidas |
| Execução de Python arbitrário | Misturada aos perfis principais | Perfil `hybrid` separado, dupla trava (perfil + variável no addon), auditoria por SHA-256; removida de `complete`/`administrator` |
| Transporte | stdio apenas | stdio + HTTP Streamable opt-in, loopback, autenticado, com rate limit |
| Contexto do cliente | 252 ferramentas sempre (~43k tokens de definições) | Perfis por fluxo: essential 35 (~5,5k), modeling 125, rendering 98, animation 83, rigging 99, hybrid 37 |
| Imagens de preview | Base64 dentro do JSON | Blocos de imagem nativos do MCP, com teto de tamanho e arquivo sempre preservado |
| GLB da bateria 4.3 | **0 animações** (defeito silencioso) | Causa raiz corrigida (default do handler), presets por classe de ativo, validação estrutural em toda exportação e reimportação comparativa |
| Animação | Sem keyframe em datablock, sem inspeção em frame arbitrário; `animation_inspect` quebrado no Blender 5.x | Keyframes em objeto/datablock/nó de material, avaliação em qualquer frame, inspeção compatível com Actions legadas e em camadas (detecção por capacidade) |
| Rigging | Parentear não criava pesos — deformação invisível | Auditoria de pesos, atribuição/transferência/normalização em lote, validação de deformação real avaliada |
| Suíte de testes | 206 ✓ / 11 ✗ / 2 – (219) | **324 ✓ / 0 ✗ / 2 – (326), verde nas duas versões** |
| Fluxos das baterias | 373 / 259 / 719 chamadas manuais | Cenários de regressão permanentes: 8 / 10 / 17 chamadas, 0 falhas |

## 3. Entregas por fase

- **F1 — Segurança e estabilidade:** token interno, validação de Host/Origin, teto de corpo, guarda de caminhos, predicado único de permissão de exec, correção do `exec_status` (GET→POST).
- **F2 — Imagens nativas:** retorno de imagem como conteúdo MCP nas ferramentas de visão; validado também num cliente real (Antigravity).
- **F3 — Transporte HTTP:** Streamable HTTP opt-in em loopback, autenticado, com rate limit e proteções de DNS-rebinding; nada exposto por padrão.
- **F4 — Perfis e lote:** perfis de ferramentas por fluxo e operações em lote com resultado por item e dry run.
- **F5 — Primitivas, malha, curvas e texto:** TORUS corrigido na raiz, parâmetros reais das primitivas, inspeção/seleção/movimento de vértices, curvas, texto, conversão para malha, inspeção de modificadores com geometria avaliada.
- **F6 — Parentesco e pivôs:** parent com preservação de mundo, origens, e `object_create_pivot` — a dobradiça que custava ~92 chamadas na bateria virou 1.
- **F6.1 — Robustez:** cisalhamento silencioso no parent rejeitado antes de mutar; proteção de datablocks compartilhados; matrizes singulares com erro estruturado; modificadores dependentes de origem reportados; validação de valores finitos. Validação prática: a montagem da capa do grimório refeita em 16 chamadas.
- **F7 — Materiais:** inspeção dinâmica de nós/sockets do shader, edição atômica de inputs do Principled por nome real, gestão de texturas e colorspace, bake com verificação por pixels.
- **F8 — Rigging com pesos:** auditoria (não ponderados, órfãos, sem normalização), atribuição em lote validada, transferência por KDTree, normalização, e validação de deformação sobre a malha avaliada com a pose aplicada e restaurada.
- **F9 — Animação:** `scene_set_frame` com bounding boxes avaliadas, keyframes em datablocks e em inputs de nós de material (a energia da luz da bateria, impossível antes, virou teste), inspeção completa de animação.
- **F10 — Blender 5.x:** `animation_inspect` reescrito sobre detecção de capacidade para Actions em camadas/slots, sem mudar o contrato de resposta; suíte dupla institucionalizada.
- **F11 — Timeouts e cor:** orçamentos de tempo configuráveis por ambiente, registro da operação corrente consultável durante renders (`GET /server/operation`), semântica honesta de timeout (a espera é abandonada, a operação não), leitura de color management com descoberta dinâmica (OCIO) e setter endurecido.
- **F12 — glTF/GLB:** presets por classe de ativo, default de animações alinhado ao exportador, validador estrutural próprio e reimportação comparativa com preservação da cena.
- **F13 — Modo híbrido:** exec isolado no perfil `hybrid` com dupla trava e trilha de auditoria; README com riscos explícitos — o modo nunca é apresentado como seguro ou equivalente às ferramentas tipadas.
- **F14 — Regressão das baterias:** os três fluxos viraram cenários permanentes com métricas em JSON comparável entre versões e ambientes.
- **F14.1 — Pendências:** segfault de contexto em background corrigido na raiz (mesh-edit); veredito de capacidade do Eevee corrigido (display, não presença de biblioteca); harness sob Xvfb; teste do backend 3D corrigido; skips revisados com evidência. **Suíte verde nas duas versões.**
- **F15 — Documentação:** este relatório, README atualizado (perfis, transporte, híbrido, timeouts, cor, presets GLB, troubleshooting) e a matriz de rastreabilidade abaixo.

## 4. Resultados de testes

Evolução da suíte (aprovados / falhos / ignorados): 219 testes no início (206/11/2, só 4.2.9) → 326 ao final (**324/0/2 nas duas versões**). As 11 falhas originais eram pré-existentes e ambientais ou de contexto; foram resolvidas por causa raiz (F14.1), não por exclusão: 7 ligadas ao Eevee/GL headless, 1 de backend externo não configurado (erro do próprio teste), 3 do trio mesh-edit (segfault de contexto no 4.2.9). Os 2 testes ignorados restantes têm justificativa verificada (seção 5).

Execução completa final (Blender 5.3.1, árvore final da Fase 15): **324 ✓ / 0 ✗ / 2 – (326)**.

## 5. Limitações e riscos residuais

1. **Append/link headless (`bpy.data.libraries.load`) derruba o processo** nas duas versões, em contexto servido sem display — defeito do Blender upstream, fora do alcance do fork. O teste correspondente segue ignorado com justificativa verificada. **Pendência registrada para a futura biblioteca de assets do estúdio:** o desenho da biblioteca (catálogo no GitHub, binários no Drive, cache local sob demanda) não deve depender de append/link via MCP headless até que uma versão do Blender sobreviva ao fluxo ou exista rota alternativa validada (ex.: append executado na máquina com display, ou importação por formatos intermediários como glTF/FBX). Re-sondar a cada ciclo de manutenção.
2. **Eevee headless puro no 5.3.1** falha na criação de contexto EGL (EGL_BAD_MATCH, Mesa surfaceless) mesmo com libEGL presente. Rotas válidas: display real ou Xvfb nesta VM (lento: compilação de shaders por software), ou a máquina do mantenedor — decisão registrada dele: Eevee de produção roda no PC dele (Radeon 680M).
3. **Cancelamento preemptivo de operações bpy é inviável** nesta arquitetura (thread principal); timeout abandona a espera, não a operação — documentado e sinalizado na resposta de erro.
4. **Concorrência entre agentes não é suportada:** cena e pilha de undo são compartilhadas; a regra operacional é um escritor por vez. Mecanismo de lease é desenho futuro, fora deste programa.
5. **`object_set_origin` exige objeto sem pai** (erro claro); uma eventual "Fase 6.2" para origens com pai fica como evolução natural, sem compromisso.
6. **Validador glTF oficial da Khronos não embutido** — o validador estrutural próprio cobre referências, contagens e integridade; validação formal de especificação é passo opcional futuro.
7. A seção Install do README aponta para o pacote npm do upstream; as alterações do fork vivem na branch de desenvolvimento e ainda não têm canal de distribuição próprio (decisão do mantenedor, junto da revisão do PR #1).

## 6. Recomendações

- Revisar e decidir o destino do **PR #1** (develop → main) e a publicação das fases 10–15 (hoje só locais e no bundle via Drive), nesta ordem.
- Para produção com o fork: perfil `essential` ou de fluxo como padrão (custo de contexto ~8× menor que o complete), `hybrid` apenas com necessidade concreta e ciência do risco.
- Manter a suíte dupla (4.2.9 + 5.3.1) como portão de qualquer mudança futura; os cenários de bateria são o canário dos fluxos artísticos.
- Re-sondar o append headless a cada nova versão do Blender adotada, por causa da biblioteca de assets (item 5.1).

## 7. Matriz de rastreabilidade

| # | Observação (origem) | Causa raiz | Correção | Teste de regressão | Fase / commits | Status |
|---|---|---|---|---|---|---|
| 1 | Rotas sem autenticação; shutdown chamável por qualquer processo local (auditoria A1–A4) | Ausência de camada de segurança na bridge | Token interno, Host/Origin, teto de corpo, guarda de caminhos | security.test.ts | F1 · 6a93cba…5defe62 | ✅ |
| 2 | `exec_status` nunca funcionava (auditoria A5) | Ferramenta usava GET; a rota é POST | Método corrigido | security.test.ts | F1 | ✅ |
| 3 | Status reportava exec desligado com ele ligado (A6) | Duas variáveis e dois critérios divergentes | Predicado único compartilhado | security.test.ts | F1 | ✅ |
| 4 | Previews em base64 poluíam o contexto (baterias) | Sem suporte a imagem nativa | Blocos `image` do MCP + teto de tamanho | image-return.test.ts + validação em cliente real | F2 · 8d1d47d… | ✅ |
| 5 | Sem transporte para clientes HTTP | Só stdio existia | Streamable HTTP opt-in, loopback, autenticado | http-transport.test.ts | F3 · a7d3077… | ✅ |
| 6 | 252 ferramentas custam ~43k tokens de contexto | Registro monolítico | Perfis por fluxo + lote | batch-profiles.test.ts | F4 · e71c84d… | ✅ |
| 7 | TORUS não criava (bateria 4.1) | Handler passava `scale` ao operador de primitiva | Correção na raiz + parâmetros reais (depth, radius2, minorRadius) | phase5.test.ts | F5 · b14c0fe… | ✅ |
| 8 | Sem inspeção/edição em nível de vértice; sem texto (4.1/4.3) | Lacuna de capacidade | mesh_inspect/select/move, curvas, texto, conversão, modifier_inspect | phase5.test.ts | F5 | ✅ |
| 9 | "Dança do pivô": ~92 chamadas por dobradiça (4.3) | Sem ferramenta de pivô/parentesco | object_create_pivot e família de parentesco | phase6.test.ts; validação prática F6.1 (16 chamadas) | F6 · 40b1590… | ✅ |
| 10 | Parent com preservação de mundo cisalhava em silêncio | Receita popular de matriz está errada para escala não uniforme | Simulação e verificação prévia (tol. 1e-4); rejeição estruturada | phase6-robustness.test.ts | F6.1 · 1ef562b… | ✅ |
| 11 | set_origin corrompia malha compartilhada; MIRROR invisível; NaN aceito | Sem guardas de datablock/avaliação/finitude | Rejeições e avisos explícitos | phase6-robustness.test.ts | F6.1 | ✅ |
| 12 | "Sheen Color" não existe; sockets descobertos na tentativa (4.2) | Nomes de socket variam e mudam | Descoberta dinâmica + edição atômica validada | phase7.test.ts | F7 · 38b6bac… | ✅ |
| 13 | Parentear ao esqueleto não gerava pesos (4.2) | Lacuna entre parenting e rigging | Auditoria/atribuição/transferência/normalização de pesos + validação de deformação avaliada | phase8.test.ts | F8 · fa761ee… | ✅ |
| 14 | Energia da luz não aceitava keyframe (4.3) | keyframe_add só alcançava o objeto | keyframe_datablock + keyframe em nó de material | phase9.test.ts | F9 · 8050b60… | ✅ |
| 15 | Sem inspeção em frame arbitrário (4.3) | Só via render de 1 frame | scene_set_frame com bounds avaliadas | phase9.test.ts | F9 | ✅ |
| 16 | animation_inspect quebrava no Blender 5.x | Actions em camadas/slots; `action.fcurves` removido | Travessia por detecção de capacidade, contrato preservado | phase10.test.ts (duas versões) | F10 · 91431ff… | ✅ |
| 17 | "Limite de 300 s" misterioso derrubava renders (4.1) | Três camadas de timeout sem coordenação | Orçamentos configuráveis + `/server/operation` + semântica honesta | phase11.test.ts, phase11-timeouts.test.ts | F11 · 1f9afc2… | ✅ |
| 18 | Look inválido era engolido em silêncio; sem leitura de cor | Setter com `except: pass`; enums OCIO dinâmicos | Descoberta por sonda viva + validação prévia total | phase11.test.ts | F11 | ✅ |
| 19 | **GLB do grimório sem nenhuma animação (4.3)** | Default do handler (`exportAnimations=False`) divergia do exportador | Default alinhado, presets, validador estrutural, reimportação comparativa | phase12.test.ts | F12 · 5bf25db… | ✅ |
| 20 | Exec misturado aos perfis principais | Desenho original do upstream | Perfil `hybrid`, dupla trava, auditoria SHA-256 | phase13.test.ts, phase13-exec.test.ts | F13 · 685d7f2… | ✅ |
| 21 | Baterias não protegiam contra regressão | Eram exercícios manuais | Cenários permanentes com métricas JSON | battery-regression.test.ts | F14 · f58f75d… | ✅ |
| 22 | Trio mesh-edit falhava só no 4.2.9 | Override de área VIEW_3D em background (região inválida) segfaultava operadores transform | Override mínimo em background no helper compartilhado | mesh-edit.test.ts 9/9 nas duas versões | F14.1 · 88b0297 | ✅ |
| 23 | Guarda do Eevee confiava na presença do libEGL | Presença ≠ contexto funcional (5.3.1: EGL_BAD_MATCH) | Veredito por display ativo; harness sob Xvfb; timeouts honestos | environment-safety.test.ts; suíte verde | F14.1 · 88b0297, 8073d48 | ✅ |
| 24 | Teste do backend 3D falhava "sem backend" sem testar isso | O teste nunca escrevia o PNG de referência | Teste corrigido (asserção idêntica) | sprint6.test.ts | F14.1 · 8073d48 | ✅ |
| 25 | Append de .blend derruba o Blender headless | `bpy.data.libraries.load` em contexto servido (upstream) | Sem correção possível no fork; skip com justificativa verificada + pendência para a biblioteca de assets | file-extras.test.ts (skip documentado) | F14.1 | ⚠️ Pendência registrada (§5.1) |

---

*Relatório consolidado da Fase 15. Relatórios individuais por fase, checklist persistente e métricas das baterias estão arquivados no Drive do estúdio (Dev → CutieFox Studio → Blender → 00_System → Documentation). Nenhum merge ou push faz parte deste relatório: ambos aguardam decisão do mantenedor.*
