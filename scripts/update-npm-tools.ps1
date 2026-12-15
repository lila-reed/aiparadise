$ErrorActionPreference = 'Stop'

$nodeHome = Join-Path $PSScriptRoot '../tools/node-v26.13.1-win-x64'
$npmPath = Join-Path $nodeHome '/npm.ps1'
#$modulesPath = Join-Path $nodeHome '/node_modules/'
$modulesPath = Join-Path $PSScriptRoot '../node_modules/'

npm config set allow-scripts=pnpm --location=user
npm config set allow-scripts=@opencode/cli --location=user

$packages = @(
    @('pnpm','-g'),
    @('@opencode/cli','-g'),
    #@('tsc',''),
    @('typescript@6',''), # run 的 TypeScript 对等依赖要求低于 7。
    @('tsx',''),
    @('esbuild',''),
    @('process',''),
    @('pm2',''),
    @('md5',''),
    @('winston',''),
    @('brew',''),
    @('math',''),
    @('tsx','--allow-scripts=esbuild'),
    @('glob',''),
    @('uuid',''),
    @('ssh2','--allow-scripts=ssh2,cpu-features'),
    @('vite',''),
    @('vitest',''),
    @('zod',''),
    @('run',''),
    @('git',''),
    #@('dev',''),
    @('build',''),
    @('sqlite',''),
    @('@types/node',''),
    @('@openai/codex',''),
    @('@openai/codex-sdk',''),
    @('@openai/agents',''),
    @('@anthropic-ai/sdk',''),
    @('@ai-sdk/anthropic@3.0.146',''),
    @('quickjs-emscripten@0.32.0',''),
    @('@anthropic-ai/claude-agent-sdk',''),
    @('protobufjs',''),
    @('@google/genai','--allow-scripts=protobufjs'),
    @('@google/adk','--allow-scripts=@google/genai,@google/genai,protobufjs,ssh2,cpu-features'),
    @('@google/adk-devtools','--allow-scripts=esbuild,@google/genai,@google/genai,protobufjs,ssh2,cpu-features'),
    #@('@strands-agents/sdk',''),
    @('@langchain/core',''),
    @('@langchain/langgraph',''),
    @('elysia',''),
    @('mastra','--allow-scripts=esbuild'),
    @('@mastra/core',''),
    @('@mastra/auth',''),
    @('@mastra/memory',''),
    @('@mastra/libsql',''),
    @('@mastra/pg',''),
    @('@mastra/cloudflare',''),
    @('@mastra/elysia',''),
    @('@mastra/mcp',''),
    @('@mastra/mcp-apps-components',''),
    @('@mastra/server',''),
    #@('@mastra/client',''),
    @('ai',''),
    @('llamaindex','--allow-scripts=tree-sitter'),
    @('@llamaindex/workflow',''),
    @('node-modules-inspector', '')
)

$env:PATH = "$nodeHome;$env:PATH"
$failedPackages = [System.Collections.Generic.List[string]]::new()

Get-ChildItem -Path $npmPath -Recurse | Unblock-File

Write-Host "-------------------------------"
foreach ($package in $packages) {
    Write-Host "Checking $($package[0])..."
    $packageName = $package[0] -replace '([^/])@[^/]+$', '$1'
    $checkingPath = Join-Path $modulesPath $packageName
    if (Test-Path -LiteralPath $checkingPath -PathType Container) {
        Write-Host "$($package[0]) is installed, upgrading..."
        #& npm upgrade -g $package[0] $package[1]
        #& npm upgrade $package[0]
    } else {
        Write-Host "$($package[0]) is not installed, installing..."
        #& npm install -g $package[0] $package[1]
        & npm install $package[0]
        if ($LASTEXITCODE -ne 0) {
            Write-Warning "npm failed to install/update $package[0] (exit code $LASTEXITCODE)."
            $failedPackages.Add($package[0])
        }
    }
    Write-Host "-------------------------------"
}

& npm install-scripts ls
& npm install-scripts approve --all

& npm i --save-dev @types/node

if ($failedPackages.Count -gt 0) {
    throw "Failed to install/update: $($failedPackages -join ', ')"
} else {
    exit
}

