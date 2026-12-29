param([string]$Folder)
$ErrorActionPreference="Stop"
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
[void][Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics,ContentType=WindowsRuntime]
[void][Windows.Storage.Streams.IRandomAccessStreamWithContentType,Windows.Storage.Streams,ContentType=WindowsRuntime]
[void][Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
[void][Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
$asTask=([System.WindowsRuntimeSystemExtensions].GetMethods()|Where-Object {$_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'})[0]
function Wait-OcrOperation($op,$type){
 $task=$asTask.MakeGenericMethod($type).Invoke($null,@($op))
 $task.Wait()
 $task.Result
}
$engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (!$engine) { throw "No Windows OCR language is installed." }
$processed = 0
foreach($i in Get-ChildItem -LiteralPath $Folder -Filter "*.png" | Sort-Object Name){
 try{
  $f=Wait-OcrOperation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($i.FullName)) ([Windows.Storage.StorageFile])
  $stream=Wait-OcrOperation ($f.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
  try{
   $b=Wait-OcrOperation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
   $img=Wait-OcrOperation ($b.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
   $result=Wait-OcrOperation ($engine.RecognizeAsync($img)) ([Windows.Media.Ocr.OcrResult])
   $processed++
   $t=$result.Text
   # Only a bounded state label leaves this helper; raw OCR text is never returned.
   $label=$null
   if($t -match 'chicken\s+dinner|winner.{0,8}winner|\bwon\b'){ $label='victory_banner' }
   elseif($t -match 'restricting play area|proceed to play area|zone is shrinking'){ $label='zone_warning' }
   elseif($t -match 'match results|rounds played|rounds won|match summary|final score|game over|\bvictory\b|\bdefeat\b'){ $label='match_results' }
   elseif($t -match 'buy phase|press to buy|purchase weapons|sell weapon|buy menu|insufficient credits'){ $label='possible_buy_menu' }
   elseif($t -match '\breplay\b|killcam|free cam|highlight reel|round replay'){ $label='replay_viewer' }
   elseif($t -match 'audio mixer|stop streaming|display capture|window capture|scene collection|studio mode|start streaming|\bobs\b'){ $label='desktop_or_obs' }
   elseif($t -match 'spectating|spectator mode'){ $label='spectator' }
   elseif($t -match 'scoreboard|toggle cursor|combat report|round history'){ $label='scoreboard' }
   elseif($t -match 'loadout|agent select|select agent|weapon wheel|equip|inventory'){ $label='loadout' }
   elseif($t -match 'loading map|loading screen'){ $label='loading' }
   elseif($t -match 'stream starting|starting soon|be right back|clip intro|top plays|best highlights'){ $label='intro_card' }
   elseif($t -match 'waiting for players|matchmaking|in queue|searching for match|main menu|return to lobby|play again'){ $label='idle_or_lobby' }
   if($label){ $i.BaseName+"|"+$label }
   $img.Dispose()
  } finally {$stream.Dispose()}
 } catch {
  [Console]::Error.WriteLine($_.Exception.Message)
 }
}

if ($processed -eq 0) { exit 2 }