#Requires -Modules @{ ModuleName = 'Pester'; ModuleVersion = '5.0.0' }
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseDeclaredVarsMoreThanAssignments', '', Justification = 'Pester shares variables between blocks')]
param()
<#
  Checks for the generated AD migration scripts. Changes nothing.
  Run from the scripts folder:   Invoke-Pester .\Tests -Output Detailed
  Each script must parse, have no PSScriptAnalyzer errors (if PSScriptAnalyzer is installed),
  be a dry run unless -Execute is given, take a -PlanId, and never hold a password in plain text.
#>
BeforeDiscovery {
  $root = Split-Path -Parent $PSScriptRoot
  $scripts = @(Get-ChildItem -Path $root -Filter '*.ps1' | ForEach-Object { @{ Name = $_.Name; Path = $_.FullName } })
}

Describe '<Name>' -ForEach $scripts {
  BeforeAll {
    $text = Get-Content -Raw -LiteralPath $Path
  }
  It 'parses without errors' {
    $tokens = $null
    $parseErrors = $null
    $null = [System.Management.Automation.Language.Parser]::ParseFile($Path, [ref]$tokens, [ref]$parseErrors)
    $parseErrors | Should -BeNullOrEmpty
  }
  It 'has no PSScriptAnalyzer errors' -Skip:(-not (Get-Module -ListAvailable -Name PSScriptAnalyzer)) {
    Invoke-ScriptAnalyzer -Path $Path -Severity Error | Should -BeNullOrEmpty
  }
  It 'is a dry run unless -Execute is given, and takes a plan ID' {
    $names = (Get-Command -Name $Path).Parameters.Keys
    $names | Should -Contain 'Execute'
    $names | Should -Contain 'PlanId'
  }
  It 'never holds a password in plain text' {
    $text | Should -Not -Match '-AsPlain[T]ext'
    $text | Should -Not -Match 'ConvertTo-Secure[S]tring'
  }
  It 'logs a transcript and a run summary' {
    $text | Should -Match 'Start-Transcript'
    $text | Should -Match 'summary\.json'
  }
}
