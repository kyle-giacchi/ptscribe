# Speaks visits.json with the two built-in Windows voices. Run through `npm run eval:audio`.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$out = Join-Path $PSScriptRoot '../node_modules/.cache/ptscribe/eval-wav'
New-Item -ItemType Directory -Force $out | Out-Null
$voices = @{ T = 'Microsoft Zira Desktop'; P = 'Microsoft David Desktop' }
$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(22050, 'Sixteen', 'Mono')

foreach ($visit in (Get-Content "$PSScriptRoot/visits.json" -Raw -Encoding UTF8 | ConvertFrom-Json)) {
  $speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $speaker.SetOutputToWaveFile((Join-Path $out "$($visit.id).wav"), $format)
  foreach ($line in $visit.lines) {
    $prompt = New-Object System.Speech.Synthesis.PromptBuilder
    if ($line -is [string]) {
      $prompt.StartVoice($voices[$line.Substring(0, 1)])
      $prompt.AppendText($line.Substring(3))
      $prompt.EndVoice()
      $prompt.AppendBreak([TimeSpan]::FromMilliseconds(500))
    } else {
      $prompt.AppendBreak([TimeSpan]::FromSeconds($line))
    }
    $speaker.Speak($prompt)
  }
  $speaker.Dispose()
}
