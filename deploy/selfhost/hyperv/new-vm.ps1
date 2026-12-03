<#
Make the LSR site's Ubuntu Server 24.04 VM on a Windows Hyper-V host (Windows 10/11 Pro or
Server), with fixed CPU and memory so the host stays usable. Run in an elevated PowerShell.

  .\new-vm.ps1 -SshKey (Get-Content ~\.ssh\id_ed25519.pub)       # step 1: create and install
  .\new-vm.ps1 -Finish                                           # step 2: after it powers off

Step 1 installs Ubuntu unattended from the server ISO, using a small CIDATA disk that the installer
reads. The installer stops once to ask "Continue with autoinstall? (yes|no)": open the VM in
Hyper-V Manager (Connect...) and type yes. When it powers off (about 10 minutes), run step 2,
which removes the installer disks, boots the VM and prints its address. Then follow
docs/self-hosting.md: copy deploy/selfhost to the VM and run bootstrap.sh.

The VM sits on Hyper-V's Default Switch (NAT): it reaches the internet, the host reaches it as
<Name>.mshome.net, and nothing outside the host can connect to it. The site goes out through
the Cloudflare Tunnel and admin access through Tailscale, so it needs no inbound ports.
#>
param(
  [string]$Name = 'lsr-web',
  [int]$Cpus = 4,
  # Share of those CPUs the VM may use at most, so the host always keeps headroom
  [int]$CpuLimitPercent = 75,
  [int]$MemoryGB = 6,
  [int]$DiskGB = 60,
  [string]$Root = 'C:\VMs',
  # https://releases.ubuntu.com/24.04/ (the live server ISO)
  [string]$Iso = 'C:\VMs\iso\ubuntu-24.04.5-live-server-amd64.iso',
  # Public key(s) for the VM's admin user, lsr; password login stays off
  [string[]]$SshKey,
  [string]$User = 'lsr',
  [switch]$Finish
)
$ErrorActionPreference = 'Stop'
$dir = Join-Path $Root $Name
$cidata = Join-Path $dir 'cidata.vhdx'

if ($Finish) {
  if ((Get-VM -Name $Name).State -ne 'Off') { throw "$Name is still running; wait for the install to power it off" }
  Get-VMDvdDrive -VMName $Name | Remove-VMDvdDrive
  Get-VMHardDiskDrive -VMName $Name | Where-Object Path -eq $cidata | Remove-VMHardDiskDrive
  Remove-Item $cidata -ErrorAction SilentlyContinue
  Set-VMFirmware -VMName $Name -FirstBootDevice (Get-VMHardDiskDrive -VMName $Name | Select-Object -First 1)
  Start-VM -Name $Name
  # linux-cloud-tools-virtual (installed below) reports the guest's address to Hyper-V
  $ip = $null
  for ($i = 0; $i -lt 60 -and -not $ip; $i++) {
    Start-Sleep -Seconds 5
    $ip = (Get-VMNetworkAdapter -VMName $Name).IPAddresses | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' } | Select-Object -First 1
  }
  "$Name is running at $ip ($Name.mshome.net from this host)"
  "Next:  scp -r deploy/selfhost ${User}@${Name}.mshome.net:~  then  ssh ${User}@${Name}.mshome.net 'sudo bash ~/selfhost/bootstrap.sh'"
  return
}

if (-not $SshKey) { throw 'Pass -SshKey with the public key you will log in with' }
if (Get-VM -Name $Name -ErrorAction SilentlyContinue) { throw "$Name already exists" }
if (-not (Test-Path $Iso)) { throw "No ISO at $Iso; download the 24.04 live server ISO from https://releases.ubuntu.com/24.04/" }
if (-not (Get-VMSwitch -Name 'Default Switch' -ErrorAction SilentlyContinue)) { throw 'This host has no Default Switch' }

New-Item -ItemType Directory -Force $dir | Out-Null
New-VM -Name $Name -Generation 2 -Path $Root -MemoryStartupBytes ($MemoryGB * 1GB) `
  -NewVHDPath (Join-Path $dir 'disk.vhdx') -NewVHDSizeBytes ($DiskGB * 1GB) -SwitchName 'Default Switch' | Out-Null
# Fixed memory and a CPU cap: the VM can never take the host's last cores or RAM. No checkpoints:
# nothing on the VM needs one (the database is Supabase; settings are app.env, backed up elsewhere).
Set-VM -Name $Name -StaticMemory -CheckpointType Disabled `
  -AutomaticStartAction Start -AutomaticStartDelay 30 -AutomaticStopAction ShutDown
Set-VMProcessor -VMName $Name -Count $Cpus -Maximum $CpuLimitPercent
# Ubuntu's boot loader is signed by Microsoft's UEFI CA, not the Windows template
Set-VMFirmware -VMName $Name -SecureBootTemplate MicrosoftUEFICertificateAuthority

# The unattended install's answers. "direct" uses the whole disk (the default LVM layout leaves
# half of it unallocated). The admin user logs in with the key only and needs no sudo password.
$keys = ($SshKey | ForEach-Object { "          - $($_.Trim())" }) -join "`n"
$userData = @"
#cloud-config
autoinstall:
  version: 1
  locale: en_US.UTF-8
  keyboard: { layout: us }
  timezone: America/Chicago
  storage:
    layout: { name: direct }
  ssh:
    install-server: true
    allow-pw: false
  packages:
    - linux-cloud-tools-virtual
  user-data:
    hostname: $Name
    users:
      - name: $User
        groups: [sudo]
        shell: /bin/bash
        sudo: "ALL=(ALL) NOPASSWD:ALL"
        lock_passwd: true
        ssh_authorized_keys:
$keys
  shutdown: poweroff
"@

# A small FAT32 disk labelled CIDATA: cloud-init's NoCloud source reads user-data and meta-data from it
New-VHD -Path $cidata -SizeBytes 64MB -Dynamic | Out-Null
$vol = Mount-VHD -Path $cidata -Passthru | Initialize-Disk -PartitionStyle MBR -PassThru |
  New-Partition -UseMaximumSize -AssignDriveLetter |
  Format-Volume -FileSystem FAT32 -NewFileSystemLabel CIDATA -Confirm:$false
$utf8 = New-Object System.Text.UTF8Encoding($false)
[IO.File]::WriteAllText("$($vol.DriveLetter):\user-data", ($userData -replace "`r`n", "`n"), $utf8)
[IO.File]::WriteAllText("$($vol.DriveLetter):\meta-data", "instance-id: $Name`n", $utf8)
Dismount-VHD -Path $cidata
Add-VMHardDiskDrive -VMName $Name -Path $cidata

Add-VMDvdDrive -VMName $Name -Path $Iso
Set-VMFirmware -VMName $Name -FirstBootDevice (Get-VMDvdDrive -VMName $Name)
Start-VM -Name $Name
"$Name is installing: $Cpus vCPUs capped at $CpuLimitPercent%, $MemoryGB GB fixed memory, $DiskGB GB disk."
"Open it in Hyper-V Manager and type yes when the installer asks to continue with autoinstall."
"When it has powered off, run:  .\new-vm.ps1 -Name $Name -Finish"
