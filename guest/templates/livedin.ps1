# Make the analysis user's profile look used: documents, desktop clutter, Recent items, browser history.
$U = $env:USERPROFILE
$docs = "$U\Documents"; $desk = "$U\Desktop"; $dl = "$U\Downloads"; $pics = "$U\Pictures"
New-Item -ItemType Directory -Force "$docs\Work","$docs\Personal","$docs\Taxes 2025","$pics\Trip Goa 2024" | Out-Null
$rand = New-Object Random 4711
function Txt($path,$body){ Set-Content -Path $path -Value $body -Encoding UTF8 }
Txt "$docs\Work\meeting notes 2026-11-18.txt" "Q4 planning sync`r`n- vendor renewal due Jan`r`n- ask Priya about the shipping report`r`n- budget sheet v3 to finance by Friday"
Txt "$docs\Work\todo.txt" "call landlord re: water heater`r`nrenew car insurance (Dec 22)`r`nsend invoices #1041-1044`r`nbook dentist"
Txt "$docs\Personal\recipes.txt" "Dal tadka: 1 cup toor dal, turmeric, ghee, cumin, garlic, dried red chilli`r`nPancakes: 1.5 cups flour, 2 eggs, milk, baking powder"
Txt "$docs\Personal\wifi and router.txt" "Router admin page 192.168.1.1 - firmware updated Aug`r`nGuest network: Ortiz_Guest"
Txt "$desk\shopping list.txt" "milk, bread, coffee filters, AA batteries, dish soap"
Txt "$desk\notes.txt" "pick up parcel from post office`r`nmeeting moved to Thursday 3pm"
# CSV and simple office-ish files
$csv = "Date,Description,Amount`r`n" + ((1..40 | ForEach-Object { "2026-$('{0:D2}' -f (($_ % 11)+1))-$('{0:D2}' -f (($_ % 27)+1)),Expense $_,$($rand.Next(150,9000))" }) -join "`r`n")
Txt "$docs\Personal\expenses 2026.csv" $csv
Txt "$docs\Taxes 2025\checklist.txt" "Form 16 - received`r`n80C proofs - pending`r`nrent receipts Apr-Mar"
# small "photos" (random bytes behind a JPEG header so sizes look normal)
foreach($n in 1..8){ $b = New-Object byte[] ($rand.Next(180000,900000)); $rand.NextBytes($b); $b[0]=0xFF;$b[1]=0xD8;$b[2]=0xFF;$b[3]=0xE0
  [IO.File]::WriteAllBytes("$pics\Trip Goa 2024\IMG_2024$('{0:D4}' -f (1100+$n*7)).jpg",$b) }
# Downloads with a couple of installers/pdf-ish files
Get-ChildItem "C:\ProgramData\YamaPrep\installers\7z*-x64.exe" | Copy-Item -Destination $dl -ErrorAction SilentlyContinue
$b = New-Object byte[] 240000; $rand.NextBytes($b); [IO.File]::WriteAllBytes("$dl\electricity_bill_nov.pdf",$b)
# spread timestamps over the last ~10 months
Get-ChildItem $U\Documents,$U\Desktop,$U\Pictures,$U\Downloads -Recurse -File | ForEach-Object {
  $t = (Get-Date).AddDays(-$rand.Next(3,300)).AddMinutes(-$rand.Next(0,1440))
  $_.CreationTime = $t; $_.LastWriteTime = $t.AddHours($rand.Next(0,48)); $_.LastAccessTime = $t.AddDays($rand.Next(0,3)) }
# Recent items (Explorer "Recent files")
$sh = New-Object -ComObject WScript.Shell; $rec = "$env:APPDATA\Microsoft\Windows\Recent"
foreach($f in Get-ChildItem $docs -Recurse -File){ $l = $sh.CreateShortcut("$rec\$($f.Name).lnk"); $l.TargetPath = $f.FullName; $l.Save() }
# Browser history: open a handful of common sites in Firefox, then close it (creates a real profile + places.sqlite)
$ff = 'C:\Program Files\Mozilla Firefox\firefox.exe'
if(Test-Path $ff){
  foreach($u in 'https://www.google.com/search?q=weather+bangalore','https://www.wikipedia.org/','https://www.youtube.com/','https://www.amazon.in/','https://news.ycombinator.com/','https://www.irctc.co.in/','https://mail.google.com/','https://www.bbc.com/news'){
    Start-Process $ff $u; Start-Sleep 6 }
  Start-Sleep 15; Get-Process firefox -ErrorAction SilentlyContinue | ForEach-Object { $_.CloseMainWindow() | Out-Null }
  Start-Sleep 5; Stop-Process -Name firefox -Force -ErrorAction SilentlyContinue }
# (Firefox/Acrobat/Edge installers already put shortcuts on the Public desktop)
