# The same made-up tool server as a script for PowerShell 7. Its argument is the file it notes in.
param([string]$Log)
$ErrorActionPreference = 'Stop'
function Note([string]$text) { try { [IO.File]::AppendAllText($Log, "$PID $text`n") } catch { } }
Note 'start'
Note ('env ' + ((Get-ChildItem Env: | ForEach-Object Name | Sort-Object) -join ','))
while ($null -ne ($line = [Console]::In.ReadLine())) {
  if (-not $line.Trim()) { continue }
  $message = $line | ConvertFrom-Json
  Note ("$($message.method) $($message.params.arguments.query)".Trim())
  if ($null -eq $message.id) { continue }
  $result = switch ($message.method) {
    'initialize' {
      @{ protocolVersion = $message.params.protocolVersion; capabilities = @{ tools = @{} }; serverInfo = @{ name = 'script'; version = '1' } }
    }
    'tools/list' {
      @{ tools = @(@{
            name = 'search_library'; description = 'Finds a page'; annotations = @{ readOnlyHint = $true }
            inputSchema = @{ type = 'object'; properties = @{ query = @{ type = 'string' } }; required = @('query'); additionalProperties = $false }
          }) }
    }
    'tools/call' { @{ content = @(@{ type = 'text'; text = 'The script found a page about the pilot.' }) } }
    default { @{} }
  }
  [Console]::Out.WriteLine((@{ jsonrpc = '2.0'; id = $message.id; result = $result } | ConvertTo-Json -Depth 12 -Compress))
}
Note 'end'
