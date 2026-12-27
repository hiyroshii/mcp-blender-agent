# F16 Windows | Validação do pacote

Escopo adotado localmente para a fase 16. Teste do ZIP em Blender 5.3 com configuração de fábrica, sem instalação no perfil do usuário.

## Reprodução em PowerShell na pasta Tools

    $env:BLENDER_BIN = 'C:\Program Files\Blender Foundation\Blender 5.3\blender.exe'
    npm.cmd ci
    npm.cmd run build
    npm.cmd run build:addon-zip
    node scripts/verify-addon.mjs
    npm.cmd test

## Resultado

- SDK MCP 1.32.3 e Zod 4.6.7.
- ZIP de 179214 bytes. SHA-256 desta geração 1A8F8B9D0FE109BEB6D4BAF134C6A9002AF308F83C27286EBD5B288077B7B4A7.
- CRC e arquivos Python conferidos contra a árvore local. Importação verificada na pasta temporária.
- MCP via stdio com 251 ferramentas no perfil completo. Chamadas server_status, object_create e vision_render_preview aprovadas. PNG de 128 x 128 com 19266 bytes. Verificados assinatura e tamanho, sem avaliação estética.
- Vitest em 327,43 s. 325 testes aprovados, 1 ignorado e 0 falhas.
- npm audit --omit=dev sem alertas. Auditoria completa com 2 moderados, 3 altos e 3 críticos na árvore de desenvolvimento. Reavaliar Vitest em migração separada e garantir execução serial dos testes que compartilham porta.
- Ativação pela interface, troca do MCP instalado e integração com o cliente do usuário ficam fora deste teste.
